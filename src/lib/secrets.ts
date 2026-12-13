import type { Env } from "../env";
import { base64ToBytes, bytesToBase64 } from "./encoding";
import { audit, type Actor } from "./audit";

/**
 * Encrypted storage for API keys and tokens.
 * Values are AES-256-GCM encrypted with SECRETS_MASTER_KEY; the secret's name is bound in as
 * additional data so a ciphertext cannot be copied onto another name.
 * Only server code calls getSecret(). Nothing in this module returns plaintext to a page.
 */

export const SECRET_NAMES = {
  SS_ACCOUNT_NUMBER: "Account number used to sign in to the S&S Activewear API",
  SS_API_KEY: "S&S Activewear API key",
  MS_TENANT_ID: "Microsoft 365 tenant (directory) ID",
  MS_CLIENT_ID: "Microsoft 365 app registration client ID",
  MS_CLIENT_SECRET: "Microsoft 365 app registration client secret",
  META_APP_SECRET: "Meta app secret, used to check that Messenger webhooks really come from Facebook",
  META_VERIFY_TOKEN: "Messenger webhook verify token (any long random text; enter the same in the Meta app)",
  META_PAGE_ACCESS_TOKEN: "Facebook Page access token, used only to look up a customer's name",
  ANTHROPIC_API_KEY: "Optional, paid: Claude API key. Leave empty to use the free Cloudflare AI",
} as const;
export type SecretName = keyof typeof SECRET_NAMES;

export function isSecretName(value: string): value is SecretName {
  return Object.prototype.hasOwnProperty.call(SECRET_NAMES, value);
}

export class SecretsNotConfiguredError extends Error {
  constructor() {
    super("SECRETS_MASTER_KEY is not set, so API keys cannot be stored or read.");
  }
}

async function masterKey(env: Env): Promise<CryptoKey> {
  if (!env.SECRETS_MASTER_KEY) throw new SecretsNotConfiguredError();
  const raw = base64ToBytes(env.SECRETS_MASTER_KEY.trim());
  if (raw.length !== 32) throw new Error("SECRETS_MASTER_KEY must be 32 bytes, base64-encoded.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptValue(env: Env, name: string, plaintext: string) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) },
    await masterKey(env),
    new TextEncoder().encode(plaintext),
  );
  return { ciphertext: bytesToBase64(new Uint8Array(ciphertext)), iv: bytesToBase64(iv) };
}

export async function decryptValue(env: Env, name: string, ciphertext: string, iv: string): Promise<string> {
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64ToBytes(iv), additionalData: new TextEncoder().encode(name) },
    await masterKey(env),
    base64ToBytes(ciphertext),
  );
  return new TextDecoder().decode(plaintext);
}

export async function setSecret(env: Env, actor: Actor, name: SecretName, value: string): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("A value is required.");
  if (trimmed.length > 4096) throw new Error("That value is too long.");
  const { ciphertext, iv } = await encryptValue(env, name, trimmed);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO secrets (name, ciphertext, iv, key_version, updated_at, updated_by) VALUES (?, ?, ?, 1, ?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET ciphertext = excluded.ciphertext, iv = excluded.iv, key_version = 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
  ).bind(name, ciphertext, iv, now, actor.userId).run();
  // The audit entry records that the value changed, never the value itself.
  await audit(env, actor, "secret.set", "secret", name);
}

export async function deleteSecret(env: Env, actor: Actor, name: SecretName): Promise<void> {
  await env.DB.prepare("DELETE FROM secrets WHERE name = ?").bind(name).run();
  await audit(env, actor, "secret.delete", "secret", name);
}

/** Server-only. Returns null when the secret has not been set. */
export async function getSecret(env: Env, name: SecretName): Promise<string | null> {
  const row = await env.DB.prepare("SELECT ciphertext, iv FROM secrets WHERE name = ?")
    .bind(name)
    .first<{ ciphertext: string; iv: string }>();
  if (!row) return null;
  return decryptValue(env, name, row.ciphertext, row.iv);
}

export type SecretStatus = { name: SecretName; description: string; isSet: boolean; updatedAt: number | null; updatedBy: string | null };

/** Safe for pages: whether each secret is set and when, never the value. */
export async function listSecretStatus(env: Env): Promise<SecretStatus[]> {
  const rows = await env.DB.prepare(
    "SELECT s.name, s.updated_at, u.name AS updated_by FROM secrets s LEFT JOIN users u ON u.id = s.updated_by",
  ).all<{ name: string; updated_at: number; updated_by: string | null }>();
  const byName = new Map(rows.results.map((row) => [row.name, row]));
  return (Object.keys(SECRET_NAMES) as SecretName[]).map((name) => {
    const row = byName.get(name);
    return { name, description: SECRET_NAMES[name], isSet: Boolean(row), updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null };
  });
}
