import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redact } from "../src/lib/audit";
import { logError } from "../src/lib/errors";
import { decryptValue, encryptValue, getSecret } from "../src/lib/secrets";
import { createTestEnv, ownerSession, request } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
let owner: string;
const KEY = "ss-live-key-DO-NOT-LEAK-12345";
beforeAll(async () => {
  t = await createTestEnv();
  owner = await ownerSession(t.env);
});
afterAll(async () => { await t?.dispose(); });

describe("encrypted secrets", () => {
  it("encrypts at rest and decrypts only on the server", async () => {
    const res = await request(t.env, "POST", "/settings/suppliers/SS_API_KEY", { cookie: owner, form: { value: `  ${KEY}  ` } });
    expect(res.status).toBe(303);
    const row = await t.env.DB.prepare("SELECT ciphertext FROM secrets WHERE name = 'SS_API_KEY'").first<{ ciphertext: string }>();
    expect(row!.ciphertext).not.toContain(KEY);
    expect(await getSecret(t.env, "SS_API_KEY")).toBe(KEY);
  });

  it("never shows the value on any page or in the audit log", async () => {
    for (const path of ["/settings/suppliers", "/logs/audit", "/"]) {
      const html = await (await request(t.env, "GET", path, { cookie: owner })).text();
      expect(html, path).not.toContain(KEY);
    }
    const audit = await t.env.DB.prepare("SELECT details_json FROM audit_log WHERE action = 'secret.set'").all<{ details_json: string }>();
    expect(audit.results).toHaveLength(1);
    expect(audit.results[0]!.details_json).not.toContain(KEY);
  });

  it("binds each ciphertext to its name and fails with the wrong master key", async () => {
    const sealed = await encryptValue(t.env, "SS_API_KEY", "abc");
    await expect(decryptValue(t.env, "SS_ACCOUNT_NUMBER", sealed.ciphertext, sealed.iv)).rejects.toThrow();
    const otherKey = { ...t.env, SECRETS_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") };
    await expect(decryptValue(otherKey, "SS_API_KEY", sealed.ciphertext, sealed.iv)).rejects.toThrow();
  });

  it("refuses to save keys when encryption isn't configured", async () => {
    const env = { ...t.env, SECRETS_MASTER_KEY: undefined };
    const res = await request(env, "POST", "/settings/suppliers/SS_ACCOUNT_NUMBER", { cookie: owner, form: { value: "12345" } });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("SECRETS_MASTER_KEY");
  });

  it("ignores unknown secret names", async () => {
    expect((await request(t.env, "POST", "/settings/suppliers/OTHER", { cookie: owner, form: { value: "x" } })).status).toBe(404);
  });
});

describe("audit log", () => {
  it("can't be edited or deleted", async () => {
    await expect(t.env.DB.prepare("UPDATE audit_log SET action = 'x'").run()).rejects.toThrow(/append-only/);
    await expect(t.env.DB.prepare("DELETE FROM audit_log").run()).rejects.toThrow(/append-only/);
  });

  it("redacts credential-looking fields", () => {
    expect(redact({ password: "p", nested: { apiKey: "k", note: "fine" }, Authorization: "Bearer x" })).toEqual({ password: "[redacted]", nested: { apiKey: "[redacted]", note: "fine" }, Authorization: "[redacted]" });
  });
});

describe("error log", () => {
  it("shows open errors and lets a manager or owner resolve them", async () => {
    await logError(t.env, "test", new Error("S&S timed out"), { token: "secret-token-value" });
    const page = await (await request(t.env, "GET", "/logs/errors", { cookie: owner })).text();
    expect(page).toContain("S&amp;S timed out");
    expect(page).not.toContain("secret-token-value");
    const row = await t.env.DB.prepare("SELECT id FROM error_log").first<{ id: number }>();
    expect((await request(t.env, "POST", `/logs/errors/${row!.id}/resolve`, { cookie: owner })).status).toBe(303);
    expect(await (await request(t.env, "GET", "/logs/errors", { cookie: owner })).text()).toContain("No open errors");
  });
});
