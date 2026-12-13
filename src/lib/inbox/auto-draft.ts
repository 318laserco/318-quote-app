import type { Env } from "../../env";
import { audit, type Actor } from "../audit";
import { logError } from "../errors";
import { getSecret } from "../secrets";
import { getSettings } from "../settings";
import { extractQuoteRequest, type ExtractedRequest } from "../quotes/extract";
import { draftQuote, requestFromExtracted } from "../quotes/service";
import type { DraftChannel } from "../quotes/store";
import { DeltaExpiredError, graphCredentials, graphToken, initialDeltaUrl, readDelta, toInbound } from "./graph";
import { aiReadsSince, finishInbound, pendingInbound, saveInbound, type InboundMessage } from "./messages";
import { messengerName } from "./messenger";
import { deleteState, getState, setState } from "./sync-state";

/**
 * Automatic drafting, run every minute by the cron trigger.
 * It reads new customer messages and saves quote drafts for an employee to check.
 * It never sends anything: a draft only goes out after someone approves it.
 */

export const AUTO_ACTOR: Actor = { userId: null, label: "automatic drafting" };
const MESSAGES_PER_RUN = 3;
const DAY = 24 * 60 * 60 * 1000;
const LOCK_MS = 5 * 60 * 1000;

export type Extract = (apiKey: string, message: { from: string; subject: string; body: string }, extraInstructions: string) => Promise<ExtractedRequest>;
export type AutomationDeps = { extract?: Extract };
export type RunSummary = { emailsSaved: number; drafted: number; notQuote: number; failed: number; skippedReason?: string };

/** Records a problem once, not every minute: a repeat of the same message is not logged again. */
async function reportOnce(env: Env, key: string, source: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if ((await getState(env, key)) === message) return;
  await setState(env, key, message);
  await logError(env, source, error);
}

async function takeLock(env: Env, now: number): Promise<boolean> {
  const result = await env.DB.prepare(
    "INSERT INTO sync_state (key, value, updated_at) VALUES ('automation.lock', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE CAST(sync_state.value AS INTEGER) < ?",
  ).bind(String(now), now, now - LOCK_MS).run();
  return (result.meta.changes ?? 0) > 0;
}

/** Pulls new inbox mail into inbound_messages. Google Voice texts forwarded by email become channel "sms". */
export async function pollEmail(env: Env, now: number, mailbox: string): Promise<number> {
  if ((await getState(env, "email.mailbox")) !== mailbox) {
    await deleteState(env, "email.delta");
    await setState(env, "email.mailbox", mailbox);
  }
  let since = Number(await getState(env, "email.since"));
  if (!since) {
    since = now;
    await setState(env, "email.since", String(since));
  }
  const token = await graphToken(await graphCredentials(env));
  const ownDomain = mailbox.split("@")[1]?.toLowerCase() ?? "";
  let link = (await getState(env, "email.delta")) ?? initialDeltaUrl(mailbox, since);
  let result;
  try {
    result = await readDelta(token, link);
  } catch (error) {
    if (!(error instanceof DeltaExpiredError)) throw error;
    link = initialDeltaUrl(mailbox, now - 60 * 60 * 1000);
    result = await readDelta(token, link);
  }
  let saved = 0;
  for (const message of result.messages) {
    const inbound = toInbound(message, ownDomain);
    if (!inbound || inbound.receivedAt < since) continue;
    if (await saveInbound(env, inbound)) saved++;
  }
  await setState(env, "email.delta", result.next);
  await deleteState(env, "email.error");
  return saved;
}

/** A unit of work: one email or text, or a run of Messenger messages from one person that has gone quiet. */
type Unit = { channel: DraftChannel; rows: InboundMessage[] };

async function nextUnits(env: Env, now: number, email: boolean, messenger: boolean, waitSeconds: number, limit: number): Promise<Unit[]> {
  const units: Unit[] = [];
  if (email) for (const row of await pendingInbound(env, ["email", "sms"], limit)) units.push({ channel: row.channel, rows: [row] });
  if (messenger && units.length < limit) {
    const threads = new Map<string, InboundMessage[]>();
    for (const row of await pendingInbound(env, ["messenger"], 300)) threads.set(row.threadKey, [...(threads.get(row.threadKey) ?? []), row]);
    for (const rows of threads.values()) {
      const last = Math.max(...rows.map((r) => r.receivedAt));
      if (now - last >= waitSeconds * 1000 && units.length < limit) units.push({ channel: "messenger", rows });
    }
  }
  return units.slice(0, limit);
}

const CHANNEL_LABEL: Record<DraftChannel, string> = { manual: "Manual", email: "Email", messenger: "Messenger", sms: "Text" };

async function processUnit(env: Env, unit: Unit, apiKey: string, instructions: string, extract: Extract): Promise<"drafted" | "not_quote" | "failed"> {
  const ids = unit.rows.map((r) => r.id);
  const first = unit.rows[0]!;
  const body = unit.rows.map((r) => r.body).join("\n\n");
  let senderName = first.senderName;
  if (unit.channel === "messenger" && !senderName) {
    senderName = await messengerName(await getSecret(env, "META_PAGE_ACCESS_TOKEN").catch(() => null), first.threadKey);
    if (senderName) await env.DB.batch(ids.map((id) => env.DB.prepare("UPDATE inbound_messages SET sender_name = ? WHERE id = ?").bind(senderName.slice(0, 200), id)));
  }
  try {
    const extracted = await extract(apiKey, { from: senderName || first.senderAddress, subject: first.subject, body }, instructions);
    await audit(env, AUTO_ACTOR, "inbox.ai_read", "inbound_message", String(first.id), { channel: unit.channel, messages: ids.length, isQuoteRequest: extracted.isQuoteRequest, items: extracted.items.length });
    if (!extracted.isQuoteRequest) {
      await finishInbound(env, ids, "not_quote", extracted.summary);
      return "not_quote";
    }
    const name = extracted.customerName || senderName;
    const draftId = await draftQuote(env, AUTO_ACTOR, {
      channel: unit.channel,
      sourceLink: first.link,
      customerName: name,
      customerEmail: unit.channel === "email" ? first.senderAddress : "",
      subject: unit.channel === "email" ? first.subject : `${CHANNEL_LABEL[unit.channel]} from ${name || first.senderName || "a customer"}`,
      customerMessage: body,
      request: requestFromExtracted(extracted),
      questions: extracted.questions,
      askedAboutTurnaround: extracted.askedAboutTurnaround,
    });
    await finishInbound(env, ids, "drafted", extracted.summary, draftId);
    return "drafted";
  } catch (error) {
    await logError(env, `auto_draft.${unit.channel}`, error, { inbound: ids });
    await finishInbound(env, ids, "failed", error instanceof Error ? error.message : "Couldn't draft this one.");
    return "failed";
  }
}

export async function runAutomation(env: Env, now = Date.now(), deps: AutomationDeps = {}): Promise<RunSummary> {
  const summary: RunSummary = { emailsSaved: 0, drafted: 0, notQuote: 0, failed: 0 };
  const settings = await getSettings(env, "automation");
  if (!settings.emailEnabled) {
    await deleteState(env, "email.since");
    await deleteState(env, "email.delta");
  }
  if (!settings.emailEnabled && !settings.messengerEnabled) return { ...summary, skippedReason: "Automatic drafting is off." };
  if (!(await takeLock(env, now))) return { ...summary, skippedReason: "Another run is still working." };
  try {
    if (settings.emailEnabled) {
      try {
        summary.emailsSaved = await pollEmail(env, now, settings.mailbox);
      } catch (error) {
        await reportOnce(env, "email.error", "auto_draft.email_sync", error);
      }
    }
    const remaining = settings.dailyAiLimit - (await aiReadsSince(env, now - DAY));
    if (remaining <= 0) {
      await reportOnce(env, "ai.limit", "auto_draft.daily_limit", new Error(`The daily limit of ${settings.dailyAiLimit} AI reads is used up; new messages wait until tomorrow.`));
      return { ...summary, skippedReason: "Daily AI limit reached." };
    }
    await deleteState(env, "ai.limit");
    const ai = await getSettings(env, "ai");
    const units = await nextUnits(env, now, settings.emailEnabled, settings.messengerEnabled, ai.messengerWaitSeconds, Math.min(MESSAGES_PER_RUN, remaining));
    if (!units.length) return summary;
    const apiKey = await getSecret(env, "ANTHROPIC_API_KEY").catch(() => null);
    if (!apiKey) {
      await reportOnce(env, "ai.error", "auto_draft.ai_key", new Error("No Claude API key is saved, so new messages are waiting unread."));
      return { ...summary, skippedReason: "No Claude API key." };
    }
    await deleteState(env, "ai.error");
    for (const unit of units) {
      const outcome = await processUnit(env, unit, apiKey, ai.instructions, deps.extract ?? extractQuoteRequest);
      if (outcome === "drafted") summary.drafted++;
      else if (outcome === "not_quote") summary.notQuote++;
      else summary.failed++;
    }
    return summary;
  } finally {
    await deleteState(env, "automation.lock");
  }
}
