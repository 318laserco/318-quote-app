import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getSettings } from "../src/lib/settings";
import { createTestEnv, ownerSession, request } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
let owner: string;
beforeAll(async () => {
  t = await createTestEnv();
  owner = await ownerSession(t.env);
});
afterAll(async () => { await t?.dispose(); });

const post = (path: string, form: Record<string, string>) => request(t.env, "POST", path, { cookie: owner, form });

describe("defaults", () => {
  it("starts with no margin floor and every automatic reply off", async () => {
    expect((await getSettings(t.env, "margins")).minimumMarginPercent).toBeNull();
    expect(Object.values((await getSettings(t.env, "autoReplies")).enabled).some(Boolean)).toBe(false);
    expect((await getSettings(t.env, "ai")).messengerWaitSeconds).toBe(45);
  });
});

describe("validation", () => {
  it("keeps the Messenger wait between 30 and 60 seconds", async () => {
    const res = await post("/settings/ai", { instructions: "", messengerWaitSeconds: "29", flagForReviewAboveQuantity: "500" });
    expect(res.status).toBe(400);
    expect((await getSettings(t.env, "ai")).messengerWaitSeconds).toBe(45);
  });

  it("saves margins, including per product line, and rejects impossible ones", async () => {
    expect((await post("/settings/margins", { minimumMarginPercent: "35", cat_embroidery: "40" })).status).toBe(303);
    expect(await getSettings(t.env, "margins")).toEqual({ minimumMarginPercent: 35, categoryMinimums: { embroidery: 40 } });
    expect((await post("/settings/margins", { minimumMarginPercent: "120" })).status).toBe(400);
    expect((await getSettings(t.env, "margins")).minimumMarginPercent).toBe(35);
  });

  it("rejects an invalid time zone", async () => {
    expect((await post("/settings/general", { businessName: "318 Laser & Apparel", timezone: "Mars/Olympus" })).status).toBe(400);
  });
});

describe("automatic replies", () => {
  it("requires the confirmation box to switch one on", async () => {
    const res = await post("/settings/auto-replies", { auto_business_hours: "1" });
    expect(res.status).toBe(400);
    expect((await getSettings(t.env, "autoReplies")).enabled.business_hours).toBeFalsy();
    expect((await post("/settings/auto-replies", { auto_business_hours: "1", confirm: "1" })).status).toBe(303);
    expect((await getSettings(t.env, "autoReplies")).enabled.business_hours).toBe(true);
  });

  it("can never switch on pricing, wholesale, complaint or refund replies", async () => {
    const res = await post("/settings/auto-replies", { auto_custom_pricing: "1", auto_refunds: "1", confirm: "1" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("always need approval");
    const enabled = (await getSettings(t.env, "autoReplies")).enabled;
    expect(enabled.custom_pricing).toBeFalsy();
    expect(enabled.refunds).toBeFalsy();
    await t.env.DB.prepare("UPDATE settings SET value_json = ? WHERE key = 'autoReplies'").bind(JSON.stringify({ enabled: { refunds: true } })).run();
    expect((await getSettings(t.env, "autoReplies")).enabled.refunds).toBeFalsy(); // a tampered row falls back to safe defaults
  });

  it("records every change with before and after values", async () => {
    const rows = await t.env.DB.prepare("SELECT details_json FROM audit_log WHERE action = 'settings.update' AND entity_id = 'margins'").all<{ details_json: string }>();
    const last = JSON.parse(rows.results.at(-1)!.details_json);
    expect(last.after.minimumMarginPercent).toBe(35);
  });
});
