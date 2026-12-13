import type { Env } from "../env";

export type Actor = { userId: number | null; label: string };
export const SYSTEM_ACTOR: Actor = { userId: null, label: "system" };

const SENSITIVE_KEY = /pass(word)?|secret|token|api[_-]?key|authorization|cookie/i;

/** Removes anything that looks like a credential before it is written to a log. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redact(item, depth + 1);
    return out;
  }
  if (typeof value === "string" && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

export async function audit(
  env: Env,
  actor: Actor,
  action: string,
  entityType: string | null = null,
  entityId: string | null = null,
  details: Record<string, unknown> = {},
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO audit_log (at, actor_user_id, actor_label, action, entity_type, entity_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(Date.now(), actor.userId, actor.label, action, entityType, entityId, JSON.stringify(redact(details))).run();
}

export type AuditEntry = {
  id: number; at: number; actor_label: string; action: string; entity_type: string | null; entity_id: string | null; details_json: string;
};

export async function listAudit(env: Env, limit = 200, beforeId?: number): Promise<AuditEntry[]> {
  const statement = beforeId
    ? env.DB.prepare("SELECT id, at, actor_label, action, entity_type, entity_id, details_json FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?").bind(beforeId, limit)
    : env.DB.prepare("SELECT id, at, actor_label, action, entity_type, entity_id, details_json FROM audit_log ORDER BY id DESC LIMIT ?").bind(limit);
  return (await statement.all<AuditEntry>()).results;
}
