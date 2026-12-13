import type { Env } from "../../env";
import { getSecret } from "../secrets";
import type { InboundChannel, NewInbound } from "./messages";

/**
 * Reads the business inbox through Microsoft Graph with an app registration (client credentials).
 * Read-only: the app registration only has Mail.Read, scoped in Exchange to the one mailbox.
 * Nothing here sends, moves, flags or marks mail as read.
 */

export const GRAPH = "https://graph.microsoft.com/v1.0";
const MAX_PAGES_PER_RUN = 5;

export class GraphNotConfiguredError extends Error {
  constructor() { super("Microsoft 365 isn't connected yet: save the tenant ID, client ID and client secret under Suppliers and API keys."); }
}

export async function graphCredentials(env: Env) {
  const [tenant, clientId, secret] = await Promise.all([
    getSecret(env, "MS_TENANT_ID").catch(() => null),
    getSecret(env, "MS_CLIENT_ID").catch(() => null),
    getSecret(env, "MS_CLIENT_SECRET").catch(() => null),
  ]);
  if (!tenant || !clientId || !secret) throw new GraphNotConfiguredError();
  return { tenant: tenant.trim(), clientId: clientId.trim(), secret: secret.trim() };
}

export async function graphToken(creds: { tenant: string; clientId: string; secret: string }): Promise<string> {
  if (!/^[A-Za-z0-9.-]+$/.test(creds.tenant)) throw new Error("The Microsoft tenant ID doesn't look right.");
  const response = await fetch(`https://login.microsoftonline.com/${creds.tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
  });
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
  if (!response.ok || !data.access_token) throw new Error(`Microsoft sign-in failed (${response.status}${data.error ? `: ${data.error}` : ""}).`);
  return data.access_token;
}

type GraphAddress = { emailAddress?: { name?: string; address?: string } };
export type GraphMessage = {
  id: string;
  "@removed"?: unknown;
  subject?: string;
  from?: GraphAddress;
  receivedDateTime?: string;
  body?: { contentType?: string; content?: string };
  webLink?: string;
  conversationId?: string;
  inferenceClassification?: string;
};
type DeltaPage = { value?: GraphMessage[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };

/** The first delta request: inbox messages received since `since`, newest first. */
export function initialDeltaUrl(mailbox: string, since: number): string {
  const params = new URLSearchParams({
    $select: "subject,from,receivedDateTime,body,webLink,conversationId,inferenceClassification",
    $filter: `receivedDateTime ge ${new Date(since).toISOString()}`,
  });
  return `${GRAPH}/users/${encodeURIComponent(mailbox)}/mailFolders/inbox/messages/delta?${params}`;
}

/**
 * Follows the delta chain from `link` for at most a few pages. Returns the messages and the link to
 * continue from next time (a nextLink if pages remain, otherwise the deltaLink).
 */
export async function readDelta(token: string, link: string): Promise<{ messages: GraphMessage[]; next: string }> {
  if (!link.startsWith(`${GRAPH}/`)) throw new Error("Unexpected Microsoft Graph link.");
  const messages: GraphMessage[] = [];
  let url = link;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}`, prefer: 'outlook.body-content-type="text", odata.maxpagesize=25' } });
    if (response.status === 410) throw new DeltaExpiredError();
    if (!response.ok) throw new Error(`Microsoft Graph returned ${response.status} reading the inbox.`);
    const data = (await response.json()) as DeltaPage;
    messages.push(...(data.value ?? []));
    if (data["@odata.deltaLink"]) return { messages, next: data["@odata.deltaLink"] };
    if (!data["@odata.nextLink"]) throw new Error("Microsoft Graph didn't return a link to continue from.");
    url = data["@odata.nextLink"];
    if (!url.startsWith(`${GRAPH}/`)) throw new Error("Unexpected Microsoft Graph link.");
  }
  return { messages, next: url };
}

export class DeltaExpiredError extends Error {
  constructor() { super("The inbox sync position expired; starting again from now."); }
}

/* ---------- Turning an email into an inbound message ---------- */

const AUTOMATED_SENDER = /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|notifications?|bounce|alerts?)([._+-]|@)/i;
const AUTOMATED_DOMAIN = /@(.+\.)?(facebookmail\.com|linkedin\.com|intuit\.com|quickbooks\.com|paypal\.com|squareup\.com|stripe\.com|google\.com|microsoft\.com|ssactivewear\.com)$/i;
/** Google Voice "Forward messages to email" sends texts from addresses at txt.voice.google.com. */
export const GOOGLE_VOICE_TEXT = /@txt\.voice\.google\.com$/i;

/** Cuts quoted earlier messages and Google Voice footers so the AI reads only what the customer just wrote. */
export function trimQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^On .{4,200} wrote:$/i.test(t)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(t)) break;
    if (/^_{8,}$/.test(t)) break;
    if (/^From: .+/i.test(t) && out.some((l) => l.trim())) break;
    if (/^To respond to this text message, reply to this email or visit Google Voice/i.test(t)) break;
    if (/^YOUR ACCOUNT\b/.test(t)) break;
    if (t.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export type EmailDecision = { channel: InboundChannel; skip: string | null };

/** Decides whether an email is a customer message worth reading, and whether it is a forwarded text. */
export function classifyEmail(message: GraphMessage, ownDomain: string): EmailDecision {
  const address = (message.from?.emailAddress?.address ?? "").toLowerCase();
  if (GOOGLE_VOICE_TEXT.test(address)) return { channel: "sms", skip: null };
  if (!address) return { channel: "email", skip: "No sender address." };
  if (ownDomain && address.endsWith(`@${ownDomain}`)) return { channel: "email", skip: "Sent by your own team." };
  if (AUTOMATED_SENDER.test(address) || AUTOMATED_DOMAIN.test(address)) return { channel: "email", skip: "Automated or no-reply sender." };
  if ((message.inferenceClassification ?? "").toLowerCase() === "other") return { channel: "email", skip: "Outlook filed it under Other (not Focused)." };
  return { channel: "email", skip: null };
}

/** For a forwarded Google Voice text, the sender name is the contact name or the phone number. */
function smsSender(message: GraphMessage): string {
  const name = message.from?.emailAddress?.name ?? "";
  const subjectMatch = (message.subject ?? "").match(/text message from (.+)$/i);
  return (name && !name.includes("@") ? name : subjectMatch?.[1] ?? name).replace(/\s*\(SMS\)\s*$/i, "").trim();
}

export function toInbound(message: GraphMessage, ownDomain: string): NewInbound | null {
  if (message["@removed"] || !message.id) return null;
  const decision = classifyEmail(message, ownDomain);
  const address = message.from?.emailAddress?.address ?? "";
  const received = Date.parse(message.receivedDateTime ?? "") || Date.now();
  const link = message.webLink?.startsWith("https://") ? message.webLink : "";
  const body = trimQuoted(message.body?.content ?? "");
  const sms = decision.channel === "sms";
  return {
    channel: decision.channel,
    externalId: message.id,
    threadKey: sms ? address.toLowerCase() : message.conversationId ?? message.id,
    senderName: sms ? smsSender(message) : message.from?.emailAddress?.name ?? "",
    senderAddress: address,
    subject: sms ? "" : message.subject ?? "",
    body: body || "(no text)",
    link,
    receivedAt: received,
    status: decision.skip ? "skipped" : "pending",
    note: decision.skip ?? "",
  };
}
