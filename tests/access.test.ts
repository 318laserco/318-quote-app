import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setCertsFetcherForTests } from "../src/lib/access";
import type { Env } from "../src/env";
import { createTestEnv, request } from "./helpers";

const TEAM = "318laser.cloudflareaccess.com";
const AUD = "test-aud-tag";
let t: Awaited<ReturnType<typeof createTestEnv>>;
let env: Env;
let signer: CryptoKeyPair;
let otherSigner: CryptoKeyPair;

const b64url = (bytes: Uint8Array | string) =>
  Buffer.from(typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes).toString("base64url");

async function token(claims: Record<string, unknown>, key = signer.privateKey, kid = "k1") {
  const header = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64url(JSON.stringify({ aud: [AUD], iss: `https://${TEAM}`, exp: now + 600, iat: now, email: "owner@318laser.test", ...claims }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(sig))}`;
}

const get = (path: string, jwt?: string) =>
  (async () => {
    const { app } = await import("../src/index");
    return app.request(path, { headers: jwt ? { "cf-access-jwt-assertion": jwt } : {} }, env);
  })();

beforeAll(async () => {
  t = await createTestEnv();
  env = { ...t.env, AUTH_MODE: "access", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
  const params = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" } as const;
  signer = (await crypto.subtle.generateKey(params, true, ["sign", "verify"])) as CryptoKeyPair;
  otherSigner = (await crypto.subtle.generateKey(params, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", signer.publicKey);
  setCertsFetcherForTests(async (url) => {
    expect(url).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1" }] }));
  });
});
afterAll(async () => { await t?.dispose(); });

describe("Cloudflare Access mode", () => {
  it("refuses everyone when Access isn't configured", async () => {
    const { app } = await import("../src/index");
    const res = await app.request("/", {}, { ...env, ACCESS_AUD: "" });
    expect(res.status).toBe(503);
  });

  it("refuses requests without a valid Access token", async () => {
    expect((await get("/")).status).toBe(403);
    expect((await get("/", "not.a.jwt")).status).toBe(403);
    expect((await get("/", await token({}, otherSigner.privateKey)))).toHaveProperty("status", 403); // forged
    expect((await get("/", await token({ aud: ["another-app"] }))).status).toBe(403);
    expect((await get("/", await token({ iss: "https://evil.cloudflareaccess.com" }))).status).toBe(403);
    expect((await get("/", await token({ exp: Math.floor(Date.now() / 1000) - 3600 }))).status).toBe(403);
  });

  it("lets a valid Access user in as an owner without a password", async () => {
    const res = await get("/settings/margins", await token({ email: "Owner@318Laser.test" }));
    expect(res.status).toBe(200);
    const row = await env.DB.prepare("SELECT role, password_hash FROM users WHERE email = ?").bind("owner@318laser.test").first<{ role: string; password_hash: string }>();
    expect(row).toEqual({ role: "owner", password_hash: "!access-only" });
    const html = await res.text();
    expect(html).not.toContain('href="/settings/team"');
    expect(html).not.toContain('href="/account/password"');
  });

  it("turns off the password sign-in and team pages", async () => {
    const jwt = await token({});
    expect((await get("/login")).status).toBe(303);
    expect((await get("/account/password", jwt)).status).toBe(404);
    expect((await get("/settings/team", jwt)).status).toBe(404);
    const { app } = await import("../src/index");
    const posted = await app.request("/login", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/x-www-form-urlencoded" }, body: "email=a%40b.c&password=x" }, env);
    expect(posted.status).toBe(404);
  });

  it("still blocks a deactivated person even if Access lets them through", async () => {
    await env.DB.prepare("UPDATE users SET active = 0 WHERE email = ?").bind("owner@318laser.test").run();
    expect((await get("/", await token({}))).status).toBe(403);
  });
});
