import type { Env } from "../../env";
import { audit, type Actor } from "../audit";
import type { QuoteRequest, QuoteResult } from "./engine";

export type DraftStatus = "needs_review" | "ready" | "approved" | "rejected";
export type DraftChannel = "manual" | "email" | "messenger" | "sms";

export type QuoteDraft = {
  id: number;
  channel: DraftChannel;
  sourceLink: string;
  createdAt: number;
  updatedAt: number;
  customerName: string;
  customerEmail: string;
  subject: string;
  customerMessage: string;
  request: QuoteRequest;
  result: QuoteResult;
  draftText: string;
  status: DraftStatus;
  decidedAt: number | null;
  decidedBy: string | null;
};

type Row = {
  id: number; channel: DraftChannel; source_link: string; created_at: number; updated_at: number; customer_name: string; customer_email: string; subject: string; customer_message: string;
  request_json: string; result_json: string; draft_text: string; status: DraftStatus; decided_at: number | null; decided_by_name: string | null;
};

const fromRow = (row: Row): QuoteDraft => ({
  id: row.id, channel: row.channel, sourceLink: row.source_link, createdAt: row.created_at, updatedAt: row.updated_at, customerName: row.customer_name, customerEmail: row.customer_email,
  subject: row.subject, customerMessage: row.customer_message, request: JSON.parse(row.request_json), result: JSON.parse(row.result_json),
  draftText: row.draft_text, status: row.status, decidedAt: row.decided_at, decidedBy: row.decided_by_name,
});

const SELECT = "SELECT q.*, u.name AS decided_by_name FROM quote_drafts q LEFT JOIN users u ON u.id = q.decided_by";

export type NewDraft = { channel: DraftChannel; sourceLink: string; customerName: string; customerEmail: string; subject: string; customerMessage: string; request: QuoteRequest; result: QuoteResult; draftText: string };

export async function createDraft(env: Env, actor: Actor, draft: NewDraft): Promise<number> {
  const now = Date.now();
  const row = await env.DB.prepare(
    "INSERT INTO quote_drafts (created_at, updated_at, created_by, channel, source_link, customer_name, customer_email, subject, customer_message, request_json, result_json, draft_text, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
  ).bind(now, now, actor.userId, draft.channel, draft.sourceLink, draft.customerName, draft.customerEmail, draft.subject, draft.customerMessage, JSON.stringify(draft.request), JSON.stringify(draft.result), draft.draftText, draft.result.status).first<{ id: number }>();
  const id = row!.id;
  // The audit entry records what was priced and the prices given; supplier costs are never in the result.
  await audit(env, actor, "quote.priced", "quote_draft", String(id), {
    channel: draft.channel,
    mode: draft.request.mode,
    status: draft.result.status,
    garmentQuantity: draft.result.garmentQuantity,
    hatQuantity: draft.result.hatQuantity,
    subtotal: draft.result.subtotal,
    lines: draft.result.lines.map((line) => ({ item: `${line.brand} ${line.style} ${line.color}`.trim(), quantity: line.quantity, locations: line.locations, tier: line.tier, prices: line.bands.map((b) => ({ sizes: b.sizes, each: b.unitPrice })), flags: line.flags })),
    flags: draft.result.flags,
  });
  return id;
}

export async function getDraft(env: Env, id: number): Promise<QuoteDraft | null> {
  const row = await env.DB.prepare(`${SELECT} WHERE q.id = ?`).bind(id).first<Row>();
  return row ? fromRow(row) : null;
}

export async function listDrafts(env: Env, limit = 100): Promise<QuoteDraft[]> {
  const rows = await env.DB.prepare(`${SELECT} ORDER BY q.created_at DESC, q.id DESC LIMIT ?`).bind(limit).all<Row>();
  return rows.results.map(fromRow);
}

export class DraftDecidedError extends Error {
  constructor() { super("This draft has already been approved or rejected, so it can't change."); }
}

export async function updateDraftText(env: Env, actor: Actor, id: number, text: string): Promise<void> {
  const before = await getDraft(env, id);
  if (!before) throw new Error("Draft not found.");
  if (before.status === "approved" || before.status === "rejected") throw new DraftDecidedError();
  await env.DB.prepare("UPDATE quote_drafts SET draft_text = ?, updated_at = ? WHERE id = ?").bind(text, Date.now(), id).run();
  await audit(env, actor, "quote.draft_edited", "quote_draft", String(id), { before: before.draftText, after: text });
}

export async function decideDraft(env: Env, actor: Actor, id: number, decision: "approved" | "rejected"): Promise<void> {
  const before = await getDraft(env, id);
  if (!before) throw new Error("Draft not found.");
  if (before.status === "approved" || before.status === "rejected") throw new DraftDecidedError();
  await env.DB.prepare("UPDATE quote_drafts SET status = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?").bind(decision, Date.now(), actor.userId, Date.now(), id).run();
  await audit(env, actor, decision === "approved" ? "quote.approved" : "quote.rejected", "quote_draft", String(id), { previousStatus: before.status, text: before.draftText });
}
