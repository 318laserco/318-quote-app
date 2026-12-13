import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { getPlatformProxy } from "wrangler";
import { app } from "../src/index";
import type { Env } from "../src/env";

export const OWNER_EMAIL = "owner@318laser.test";
export const OWNER_PASSWORD = "initial-owner-pass-123";

/** A fresh local D1 database with every migration applied, exactly as `wrangler d1 migrations apply` does it. */
export async function createTestEnv() {
  const dir = mkdtempSync(join(tmpdir(), "quote-app-test-"));
  execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "migrations", "apply", "318-quote-app", "--local", "--persist-to", dir], {
    stdio: "pipe",
    env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
  });
  const proxy = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: { path: join(dir, "v3") }, remoteBindings: false });
  const env: Env = {
    ...proxy.env,
    AUTH_MODE: "password",
    SECRETS_MASTER_KEY: randomBytes(32).toString("base64"),
    INITIAL_OWNER_EMAIL: OWNER_EMAIL,
    INITIAL_OWNER_PASSWORD: OWNER_PASSWORD,
  };
  return {
    env,
    async dispose() {
      await proxy.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

type RequestOptions = { cookie?: string; form?: Record<string, string>; origin?: string | null };

export async function request(env: Env, method: "GET" | "POST", path: string, options: RequestOptions = {}) {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (method === "POST") {
    if (options.origin !== null) headers.origin = options.origin ?? "http://localhost";
    headers["content-type"] = "application/x-www-form-urlencoded";
  }
  return app.request(path, { method, headers, body: options.form ? new URLSearchParams(options.form).toString() : undefined }, env);
}

export function sessionCookie(response: Response): string {
  const header = response.headers.get("set-cookie") ?? "";
  const match = header.match(/quote_session=([^;]+)/);
  if (!match) throw new Error(`No session cookie in response (status ${response.status})`);
  return `quote_session=${match[1]}`;
}

export async function signInAs(env: Env, email: string, password: string): Promise<string> {
  const response = await request(env, "POST", "/login", { form: { email, password } });
  return sessionCookie(response);
}

/** Signs in the bootstrap owner and clears the forced password change. Returns the session cookie. */
export async function ownerSession(env: Env): Promise<string> {
  let cookie = await signInAs(env, OWNER_EMAIL, OWNER_PASSWORD);
  const changed = await request(env, "POST", "/account/password", { cookie, form: { current: OWNER_PASSWORD, next: "owner-real-password-456" } });
  if (changed.status !== 303) throw new Error(`Password change failed: ${changed.status}`);
  return cookie;
}

/** Adds a team member through the UI as the owner, then signs them in with a changed password. */
export async function memberSession(env: Env, ownerCookie: string, role: "owner" | "manager" | "staff", email: string): Promise<string> {
  const temp = "temporary-pass-789";
  const added = await request(env, "POST", "/settings/team", { cookie: ownerCookie, form: { name: role, email, role, temporaryPassword: temp } });
  if (added.status !== 303) throw new Error(`Add member failed: ${added.status} ${await added.text()}`);
  const cookie = await signInAs(env, email, temp);
  await request(env, "POST", "/account/password", { cookie, form: { current: temp, next: `${role}-chosen-password-1` } });
  return cookie;
}
