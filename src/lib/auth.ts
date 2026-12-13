import type { Env } from "../env";
import { randomToken, sha256 } from "./encoding";
import { hashPassword, passwordProblem, verifyPassword } from "./passwords";
import { audit, SYSTEM_ACTOR, type Actor } from "./audit";
import type { Role } from "./permissions";

export const SESSION_COOKIE = "quote_session";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // one working day
const MAX_FAILURES = 8;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

export type CurrentUser = { id: number; email: string; name: string; role: Role; mustChangePassword: boolean; viaAccess?: boolean };

export function authMode(env: Env): "access" | "password" {
  return env.AUTH_MODE === "password" ? "password" : "access";
}

/**
 * Access mode: the person was already let in by Cloudflare Access. They get a team row (owner by default,
 * so the audit log and "changed by" columns name them) but no password; a deactivated row is still refused.
 */
export async function userForAccessEmail(env: Env, email: string): Promise<CurrentUser | null> {
  const now = Date.now();
  const inserted = await env.DB.prepare(
    "INSERT INTO users (email, name, role, password_hash, active, must_change_password, created_at, updated_at) VALUES (?, ?, 'owner', '!access-only', 1, 0, ?, ?) ON CONFLICT(email) DO NOTHING",
  ).bind(email, email.split("@")[0] ?? email, now, now).run();
  const row = await env.DB.prepare("SELECT id, email, name, role, active FROM users WHERE email = ?").bind(email).first<{ id: number; email: string; name: string; role: Role; active: number }>();
  if (!row || row.active !== 1) return null;
  if (inserted.meta.changes) await audit(env, { userId: row.id, label: email }, "user.first_access", "user", String(row.id));
  return { id: row.id, email: row.email, name: row.name, role: row.role, mustChangePassword: false, viaAccess: true };
}

export function actorFor(user: CurrentUser): Actor {
  return { userId: user.id, label: user.email };
}

export async function userForSession(env: Env, token: string | undefined | null): Promise<CurrentUser | null> {
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, u.role, u.must_change_password FROM sessions s JOIN users u ON u.id = s.user_id " +
      "WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1 LIMIT 1",
  ).bind(await sha256(token), Date.now()).first<{ id: number; email: string; name: string; role: Role; must_change_password: number }>();
  if (!row) return null;
  return { id: row.id, email: row.email, name: row.name, role: row.role, mustChangePassword: row.must_change_password === 1 };
}

async function createSession(env: Env, userId: number): Promise<string> {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), userId, now + SESSION_TTL_MS, now),
  ]);
  return token;
}

export async function endSession(env: Env, token: string | undefined | null): Promise<void> {
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
}

async function isRateLimited(env: Env, key: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT failures, window_start FROM login_attempts WHERE key = ?").bind(key).first<{ failures: number; window_start: number }>();
  return Boolean(row && Date.now() - row.window_start < FAILURE_WINDOW_MS && row.failures >= MAX_FAILURES);
}

async function recordFailure(env: Env, key: string): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO login_attempts (key, failures, window_start) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET " +
      "failures = CASE WHEN ? - window_start >= ? THEN 1 ELSE failures + 1 END, " +
      "window_start = CASE WHEN ? - window_start >= ? THEN ? ELSE window_start END",
  ).bind(key, now, now, FAILURE_WINDOW_MS, now, FAILURE_WINDOW_MS, now).run();
}

/** Creates the first owner from INITIAL_OWNER_* secrets, only while no users exist. */
async function bootstrapOwner(env: Env, email: string, password: string): Promise<void> {
  if (!env.INITIAL_OWNER_EMAIL || !env.INITIAL_OWNER_PASSWORD) return;
  if (email !== env.INITIAL_OWNER_EMAIL.trim().toLowerCase() || password !== env.INITIAL_OWNER_PASSWORD) return;
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
  if (Number(count?.n ?? 0) !== 0) return;
  const now = Date.now();
  const result = await env.DB.prepare(
    "INSERT INTO users (email, name, role, password_hash, active, must_change_password, created_at, updated_at) " +
      "SELECT ?, 'Owner', 'owner', ?, 1, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)",
  ).bind(email, await hashPassword(password), now, now).run();
  if (result.meta.changes) await audit(env, SYSTEM_ACTOR, "user.bootstrap_owner", "user", email);
}

export type SignInResult = { ok: true; token: string; user: CurrentUser } | { ok: false; message: string };

export async function signIn(env: Env, rawEmail: string, password: string, clientIp: string): Promise<SignInResult> {
  const email = rawEmail.trim().toLowerCase();
  const generic = { ok: false as const, message: "That email and password didn't match an active account." };
  if (!email || !password || email.length > 254 || password.length > 200) return generic;
  const limitKey = `${email}|${clientIp}`;
  if (await isRateLimited(env, limitKey)) return { ok: false, message: "Too many attempts. Wait 15 minutes and try again." };

  await bootstrapOwner(env, email, password);
  const row = await env.DB.prepare("SELECT id, email, name, role, password_hash, must_change_password FROM users WHERE email = ? AND active = 1")
    .bind(email)
    .first<{ id: number; email: string; name: string; role: Role; password_hash: string; must_change_password: number }>();
  if (!row || !(await verifyPassword(password, row.password_hash))) {
    await recordFailure(env, limitKey);
    await audit(env, { userId: null, label: email }, "auth.sign_in_failed", "user", email, { ip: clientIp });
    return generic;
  }
  await env.DB.prepare("DELETE FROM login_attempts WHERE key = ?").bind(limitKey).run();
  const token = await createSession(env, row.id);
  const user: CurrentUser = { id: row.id, email: row.email, name: row.name, role: row.role, mustChangePassword: row.must_change_password === 1 };
  await audit(env, actorFor(user), "auth.sign_in", "user", String(row.id), { ip: clientIp });
  return { ok: true, token, user };
}

export async function changeOwnPassword(env: Env, user: CurrentUser, current: string, next: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<{ password_hash: string }>();
  if (!row || !(await verifyPassword(current, row.password_hash))) return "Your current password is not correct.";
  const problem = passwordProblem(next);
  if (problem) return problem;
  if (next === current) return "Choose a password different from your current one.";
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?").bind(await hashPassword(next), Date.now(), user.id),
  ]);
  await audit(env, actorFor(user), "user.password_change", "user", String(user.id));
  return null;
}
