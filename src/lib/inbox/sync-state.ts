import type { Env } from "../../env";

/** Small key/value store for sync positions. Values are never secrets. */
export async function getState(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT value FROM sync_state WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

export async function setState(env: Env, key: string, value: string): Promise<void> {
  await env.DB.prepare("INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(key, value, Date.now()).run();
}

export async function deleteState(env: Env, key: string): Promise<void> {
  await env.DB.prepare("DELETE FROM sync_state WHERE key = ?").bind(key).run();
}
