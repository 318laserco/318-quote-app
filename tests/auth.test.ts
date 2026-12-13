import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnv, memberSession, OWNER_EMAIL, OWNER_PASSWORD, ownerSession, request, signInAs } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
let owner: string;
beforeAll(async () => {
  t = await createTestEnv();
});
afterAll(async () => { await t?.dispose(); });

describe("first owner", () => {
  it("rejects a wrong bootstrap password without creating anyone", async () => {
    const res = await request(t.env, "POST", "/login", { form: { email: OWNER_EMAIL, password: "not-the-password" } });
    expect(res.status).toBe(401);
    const n = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    expect(n?.n).toBe(0);
  });

  it("creates the owner on first sign-in and forces a password change", async () => {
    const res = await request(t.env, "POST", "/login", { form: { email: OWNER_EMAIL.toUpperCase(), password: OWNER_PASSWORD } });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account/password");
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    const cookie = res.headers.get("set-cookie")!.match(/quote_session=[^;]+/)![0];
    const home = await request(t.env, "GET", "/", { cookie });
    expect(home.headers.get("location")).toBe("/account/password");
  });

  it("stops honouring the bootstrap secrets once anyone exists", async () => {
    owner = await ownerSession(t.env);
    const res = await request(t.env, "POST", "/login", { form: { email: OWNER_EMAIL, password: OWNER_PASSWORD } });
    expect(res.status).toBe(401);
    const rows = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM users").first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });
});

describe("sign-in protection", () => {
  it("locks an email and IP out after repeated failures", async () => {
    const email = "lockout@318laser.test";
    let last: Response | undefined;
    for (let i = 0; i < 9; i += 1) last = await request(t.env, "POST", "/login", { form: { email, password: "wrong-password-xx" } });
    expect(await last!.text()).toContain("Too many attempts");
  });

  it("blocks form posts from another site or with no origin", async () => {
    const cross = await request(t.env, "POST", "/settings/ai", { cookie: owner, origin: "https://evil.example", form: { instructions: "x", messengerWaitSeconds: "45", flagForReviewAboveQuantity: "500" } });
    expect(cross.status).toBe(403);
    const none = await request(t.env, "POST", "/logout", { cookie: owner, origin: null });
    expect(none.status).toBe(403);
  });

  it("ends a deactivated employee's sessions immediately", async () => {
    const staff = await memberSession(t.env, owner, "staff", "leaver@318laser.test");
    expect((await request(t.env, "GET", "/", { cookie: staff })).status).toBe(200);
    const row = await t.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind("leaver@318laser.test").first<{ id: number }>();
    await request(t.env, "POST", `/settings/team/${row!.id}/active`, { cookie: owner, form: { active: "0" } });
    expect((await request(t.env, "GET", "/", { cookie: staff })).status).toBe(303);
    expect((await request(t.env, "POST", "/login", { form: { email: "leaver@318laser.test", password: "staff-chosen-password-1" } })).status).toBe(401);
  });

  it("signs out and invalidates the session", async () => {
    const cookie = await signInAs(t.env, OWNER_EMAIL, "owner-real-password-456");
    await request(t.env, "POST", "/logout", { cookie });
    expect((await request(t.env, "GET", "/", { cookie })).status).toBe(303);
  });

  it("stores only hashes of passwords and session tokens", async () => {
    const user = await t.env.DB.prepare("SELECT password_hash FROM users WHERE email = ?").bind(OWNER_EMAIL).first<{ password_hash: string }>();
    expect(user!.password_hash).toMatch(/^pbkdf2_sha256\$100000\$/);
    const token = owner.split("=")[1]!;
    const session = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM sessions WHERE token_hash = ?").bind(token).first<{ n: number }>();
    expect(session?.n).toBe(0);
  });
});
