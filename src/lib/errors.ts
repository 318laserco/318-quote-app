import type { Env } from "../env";
import { audit, redact, type Actor } from "./audit";

/** Records an error for the dashboard. Never throws, so it is safe inside error handlers. */
export async function logError(env: Env, source: string, error: unknown, details: Record<string, unknown> = {}): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  try {
    await env.DB.prepare("INSERT INTO error_log (at, source, message, details_json) VALUES (?, ?, ?, ?)")
      .bind(Date.now(), source, message.slice(0, 1000), JSON.stringify(redact(details)))
      .run();
  } catch (cause) {
    console.error("Could not write error_log", cause, message);
  }
}

export type ErrorEntry = { id: number; at: number; source: string; message: string; details_json: string; resolved_at: number | null; resolved_by_name: string | null };

export async function listErrors(env: Env, includeResolved: boolean, limit = 200): Promise<ErrorEntry[]> {
  const where = includeResolved ? "" : "WHERE e.resolved_at IS NULL";
  return (
    await env.DB.prepare(
      `SELECT e.id, e.at, e.source, e.message, e.details_json, e.resolved_at, u.name AS resolved_by_name FROM error_log e LEFT JOIN users u ON u.id = e.resolved_by ${where} ORDER BY e.id DESC LIMIT ?`,
    ).bind(limit).all<ErrorEntry>()
  ).results;
}

export async function countOpenErrors(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM error_log WHERE resolved_at IS NULL").first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function resolveError(env: Env, actor: Actor, id: number): Promise<void> {
  const result = await env.DB.prepare("UPDATE error_log SET resolved_at = ?, resolved_by = ? WHERE id = ? AND resolved_at IS NULL")
    .bind(Date.now(), actor.userId, id)
    .run();
  if (result.meta.changes) await audit(env, actor, "error.resolve", "error", String(id));
}
