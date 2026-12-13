import type { Env } from "../../env";

export type InboundChannel = "email" | "messenger" | "sms";
export type InboundStatus = "pending" | "skipped" | "not_quote" | "drafted" | "failed";

export type InboundMessage = {
  id: number;
  channel: InboundChannel;
  externalId: string;
  threadKey: string;
  senderName: string;
  senderAddress: string;
  subject: string;
  body: string;
  link: string;
  receivedAt: number;
  status: InboundStatus;
  note: string;
  draftId: number | null;
  processedAt: number | null;
};

type Row = {
  id: number; channel: InboundChannel; external_id: string; thread_key: string; sender_name: string; sender_address: string; subject: string; body: string;
  link: string; received_at: number; status: InboundStatus; note: string; draft_id: number | null; processed_at: number | null;
};

const fromRow = (r: Row): InboundMessage => ({
  id: r.id, channel: r.channel, externalId: r.external_id, threadKey: r.thread_key, senderName: r.sender_name, senderAddress: r.sender_address, subject: r.subject,
  body: r.body, link: r.link, receivedAt: r.received_at, status: r.status, note: r.note, draftId: r.draft_id, processedAt: r.processed_at,
});

export const MAX_BODY = 20_000;

export type NewInbound = Omit<InboundMessage, "id" | "draftId" | "processedAt">;

/** Saves a message once; a repeat of the same channel + external id is ignored. Returns true if it was new. */
export async function saveInbound(env: Env, m: NewInbound): Promise<boolean> {
  const result = await env.DB.prepare(
    `INSERT INTO inbound_messages (channel, external_id, thread_key, sender_name, sender_address, subject, body, link, received_at, status, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(channel, external_id) DO NOTHING`,
  ).bind(m.channel, m.externalId.slice(0, 500), m.threadKey.slice(0, 500), m.senderName.slice(0, 200), m.senderAddress.slice(0, 320), m.subject.slice(0, 500),
    m.body.slice(0, MAX_BODY), m.link.slice(0, 2000), m.receivedAt, m.status, m.note.slice(0, 500)).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function getInbound(env: Env, id: number): Promise<InboundMessage | null> {
  const row = await env.DB.prepare("SELECT * FROM inbound_messages WHERE id = ?").bind(id).first<Row>();
  return row ? fromRow(row) : null;
}

export async function listInbound(env: Env, limit = 200): Promise<InboundMessage[]> {
  const rows = await env.DB.prepare("SELECT * FROM inbound_messages ORDER BY received_at DESC, id DESC LIMIT ?").bind(limit).all<Row>();
  return rows.results.map(fromRow);
}

export async function pendingInbound(env: Env, channels: InboundChannel[], limit: number): Promise<InboundMessage[]> {
  if (!channels.length) return [];
  const marks = channels.map(() => "?").join(", ");
  const rows = await env.DB.prepare(`SELECT * FROM inbound_messages WHERE status = 'pending' AND channel IN (${marks}) ORDER BY received_at, id LIMIT ?`)
    .bind(...channels, limit).all<Row>();
  return rows.results.map(fromRow);
}

export async function finishInbound(env: Env, ids: number[], status: InboundStatus, note: string, draftId: number | null = null): Promise<void> {
  const now = Date.now();
  await env.DB.batch(ids.map((id) => env.DB.prepare("UPDATE inbound_messages SET status = ?, note = ?, draft_id = ?, processed_at = ? WHERE id = ?").bind(status, note.slice(0, 500), draftId, now, id)));
}

/** Puts a failed or skipped message back in line for the AI. */
export async function retryInbound(env: Env, id: number): Promise<void> {
  await env.DB.prepare("UPDATE inbound_messages SET status = 'pending', note = '', processed_at = NULL WHERE id = ? AND status IN ('failed', 'skipped', 'not_quote')").bind(id).run();
}

/** How many messages the AI has read in the last 24 hours (the daily cost limit). */
export async function aiReadsSince(env: Env, since: number): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM inbound_messages WHERE processed_at >= ? AND status IN ('drafted', 'not_quote', 'failed')").bind(since).first<{ n: number }>();
  return Number(row?.n ?? 0);
}
