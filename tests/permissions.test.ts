import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { can, PERMISSIONS, ROLES } from "../src/lib/permissions";
import { createTestEnv, memberSession, OWNER_EMAIL, ownerSession, request } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
let owner: string, manager: string, staff: string;
beforeAll(async () => {
  t = await createTestEnv();
  owner = await ownerSession(t.env);
  manager = await memberSession(t.env, owner, "manager", "manager@318laser.test");
  staff = await memberSession(t.env, owner, "staff", "staff@318laser.test");
});
afterAll(async () => { await t?.dispose(); });

describe("role matrix", () => {
  it("keeps pricing, margins, keys and auto-replies owner-only", () => {
    for (const p of ["margins.manage", "secrets.manage", "autoreply.manage", "team.manage"] as const) {
      expect(ROLES.filter((r) => can(r, p))).toEqual(["owner"]);
    }
    expect(Object.keys(PERMISSIONS)).toContain("inbox.work");
  });
});

describe("pages by role", () => {
  const pages = ["/settings/team", "/settings/suppliers", "/settings/margins", "/settings/ai", "/settings/auto-replies", "/settings/general", "/logs/audit", "/logs/errors"];

  it("lets the owner open every page", async () => {
    for (const p of pages) expect((await request(t.env, "GET", p, { cookie: owner })).status, p).toBe(200);
  });

  it("keeps staff out of every settings and log page", async () => {
    for (const p of pages) expect((await request(t.env, "GET", p, { cookie: staff })).status, p).toBe(403);
    expect((await request(t.env, "GET", "/", { cookie: staff })).status).toBe(200);
  });

  it("lets a manager edit AI instructions but not margins, keys, team or auto-replies", async () => {
    const ai = await request(t.env, "POST", "/settings/ai", { cookie: manager, form: { instructions: "Sign off as the 318 team.", messengerWaitSeconds: "40", flagForReviewAboveQuantity: "300" } });
    expect(ai.status).toBe(303);
    expect((await request(t.env, "POST", "/settings/margins", { cookie: manager, form: { minimumMarginPercent: "5" } })).status).toBe(403);
    expect((await request(t.env, "POST", "/settings/suppliers/SS_API_KEY", { cookie: manager, form: { value: "x" } })).status).toBe(403);
    expect((await request(t.env, "POST", "/settings/auto-replies", { cookie: manager, form: {} })).status).toBe(403);
    expect((await request(t.env, "GET", "/settings/team", { cookie: manager })).status).toBe(403);
  });
});

describe("team safeguards", () => {
  it("won't demote or deactivate the last active owner", async () => {
    const me = await t.env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(OWNER_EMAIL).first<{ id: number }>();
    const demote = await request(t.env, "POST", `/settings/team/${me!.id}/role`, { cookie: owner, form: { role: "manager" } });
    expect(demote.status).toBe(400);
    expect(await demote.text()).toContain("last active owner");
  });

  it("rejects duplicate emails and short temporary passwords", async () => {
    const dup = await request(t.env, "POST", "/settings/team", { cookie: owner, form: { name: "Dup", email: "STAFF@318laser.test", role: "staff", temporaryPassword: "long-enough-pass-1" } });
    expect(await dup.text()).toContain("already on the team");
    const short = await request(t.env, "POST", "/settings/team", { cookie: owner, form: { name: "New", email: "new@318laser.test", role: "staff", temporaryPassword: "short" } });
    expect(await short.text()).toContain("at least 12 characters");
  });
});
