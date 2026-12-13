import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadPricingSettings } from "../src/lib/pricing/price-sheet";
import { LIVE_PRICING } from "./fixtures/pricing";
import { makeFakeSs, seedPricingDb } from "./fixtures/services";
import { createTestEnv, memberSession, ownerSession, request } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
let owner: string;
const realFetch = globalThis.fetch;
const ssCalls: string[] = [];

const fakeSs = makeFakeSs(realFetch, ssCalls);

beforeAll(async () => {
  t = await createTestEnv();
  owner = await ownerSession(t.env);
  vi.stubGlobal("fetch", fakeSs);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await t?.dispose();
});

const post = (path: string, form: Record<string, string>, cookie = owner) => request(t.env, "POST", path, { cookie, form });
const get = (path: string, cookie = owner) => request(t.env, "GET", path, { cookie });

const hoodieOrder = {
  action: "price", customerName: "Maci", customerEmail: "office@example.test", subject: "Re: NEW INQUIRY - HOODIES", message: "We would like 20 grey hoodies and 20 black hoodies.", mode: "order",
  item0_kind: "garment", item0_description: "grey hoodies", item0_brand: "Gildan", item0_style: "18500", item0_color: "Sport Grey", item0_locations: "1", item0_sizes: "S 1, M 6, L 7, XL 5, XXL 1",
  item1_kind: "garment", item1_description: "black hoodies", item1_brand: "Gildan", item1_style: "18500", item1_color: "Black", item1_locations: "1", item1_sizes: "S 1, M 6, L 7, XL 5, XXL 1",
};

async function priceAndOpen(form: Record<string, string>, cookie = owner) {
  const res = await post("/quotes/new", form, cookie);
  expect(res.status).toBe(303);
  const path = res.headers.get("location")!;
  return { path, id: Number(path.split("/").pop()), html: await (await get(path, cookie)).text() };
}

const seedPriceSheet = () => seedPricingDb(t.env.PRICING_DB!);

describe("before the Price Sheet and S&S are reachable", () => {
  it("prices nothing and sends the draft to review", async () => {
    expect(await loadPricingSettings(t.env)).toBeNull();
    const { html } = await priceAndOpen(hoodieOrder);
    expect(html).toContain("Needs review");
    expect(html).toContain("Price Sheet");
    expect(html).toContain("I&#39;m getting exact pricing together");
    expect(ssCalls).toHaveLength(0);
  });
});

describe("quoting from the Price Sheet and S&S", () => {
  beforeAll(async () => {
    await seedPriceSheet();
    expect(await post("/settings/suppliers/SS_ACCOUNT_NUMBER", { value: "12345" })).toHaveProperty("status", 303);
    expect(await post("/settings/suppliers/SS_API_KEY", { value: "ss-test-key" })).toHaveProperty("status", 303);
  });

  it("reads the live tiers from the Price Sheet's database", async () => {
    expect(await loadPricingSettings(t.env)).toEqual(LIVE_PRICING);
  });

  let hoodieId = 0;
  it("prices the hoodie order like 318 did, without showing or logging supplier costs", async () => {
    const { id, html } = await priceAndOpen(hoodieOrder);
    hoodieId = id;
    expect(html).toContain("Ready to approve");
    expect(html).toContain("you&#39;d be looking at $27.50 each for S–XL and $30.50 for 2XL!");
    expect(html).toContain("$1,106.00");
    expect(html).toContain("You&#39;d be looking at about $1,222.13 for your total! That price includes taxes.");
    expect(html).toContain("36–50");
    expect(html).not.toMatch(/11\.6|13\.1/);
    const audit = await t.env.DB.prepare("SELECT details_json FROM audit_log WHERE action = 'quote.priced' AND entity_id = ?").bind(String(id)).first<{ details_json: string }>();
    expect(audit!.details_json).toContain("27.5");
    expect(audit!.details_json).not.toMatch(/11\.6|13\.1|SKU-/);
  });

  it("lets an employee edit the reply, then approve it, after which it is locked", async () => {
    expect((await post(`/quotes/${hoodieId}/text`, { text: "Hi Maci,\n\nEdited reply.\n\nThanks," })).status).toBe(303);
    expect((await post(`/quotes/${hoodieId}/approve`, {})).status).toBe(303);
    const html = await (await get(`/quotes/${hoodieId}`)).text();
    expect(html).toContain("Approved");
    expect(html).toContain("Edited reply.");
    expect((await post(`/quotes/${hoodieId}/text`, { text: "changed later" })).status).toBe(409);
    expect((await post(`/quotes/${hoodieId}/reject`, {})).status).toBe(409);
    await expect(t.env.DB.prepare("UPDATE quote_drafts SET draft_text = 'x' WHERE id = ?").bind(hoodieId).run()).rejects.toThrow(/already decided/);
    const actions = await t.env.DB.prepare("SELECT action FROM audit_log WHERE entity_id = ? AND entity_type = 'quote_draft' ORDER BY id").bind(String(hoodieId)).all<{ action: string }>();
    expect(actions.results.map((r) => r.action)).toEqual(["quote.priced", "quote.draft_edited", "quote.approved"]);
  });

  it("needs the employee to confirm flagged items before approving", async () => {
    const { id, html } = await priceAndOpen({ action: "price", customerName: "Hanson", mode: "options", item0_description: "short sleeve shirts", item0_brand: "Gildan", item0_style: "5000", item0_color: "Kelly Green", item0_quantity: "15", item1_description: "sweatshirts", item1_brand: "Gildan", item1_style: "18000", item1_color: "Kelly Green", item1_quantity: "15" });
    expect(html).toContain("Needs review");
    expect(html).toContain("Number of print locations wasn&#39;t given");
    expect(html).toContain("$13.00 each for S–XL");
    expect((await post(`/quotes/${id}/approve`, {})).status).toBe(400);
    expect((await post(`/quotes/${id}/approve`, { checked: "on" })).status).toBe(303);
  });

  it("keeps large orders for a manager or owner", async () => {
    expect((await post("/settings/ai", { instructions: "", messengerWaitSeconds: "45", flagForReviewAboveQuantity: "30" })).status).toBe(303);
    const staff = await memberSession(t.env, owner, "staff", "staff@318laser.test");
    const { id, html } = await priceAndOpen(hoodieOrder, staff);
    expect(html).toContain("a manager or owner approves it");
    expect((await post(`/quotes/${id}/approve`, { checked: "on" }, staff)).status).toBe(403);
    expect((await post(`/quotes/${id}/approve`, { checked: "on" })).status).toBe(303);
  });

  it("explains a bad size list instead of guessing", async () => {
    const res = await post("/quotes/new", { ...hoodieOrder, item0_sizes: "a few mediums" });
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("Item 1: Couldn&#39;t read");
  });

  it("won't read an email with AI when no AI is connected", async () => {
    const env = { ...t.env, AI: undefined };
    const page = await (await request(env, "GET", "/quotes/new", { cookie: owner })).text();
    expect(page).toContain("Cloudflare AI isn&#39;t connected");
    const res = await request(env, "POST", "/quotes/new", { cookie: owner, form: { action: "read", message: "How much for 40 hoodies?" } });
    expect(res.status).toBe(400);
  });

  it("fills the form from the free Cloudflare AI without any Claude key", async () => {
    const answer = { isQuoteRequest: true, customerName: "Dee", mode: "order", questions: [], askedAboutTurnaround: false, summary: "Hoodies.", items: [{ kind: "garment", description: "black hoodies", brand: "Gildan", style: "18500", color: "Black", locations: 1, sizes: [], quantity: 40 }] };
    const env = { ...t.env, AI: { run: async () => ({ response: answer }) } as unknown as Ai };
    const res = await request(env, "POST", "/quotes/new", { cookie: owner, form: { action: "read", message: "How much for 40 black Gildan 18500 hoodies?" } });
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('value="18500"');
    expect(html).toContain('value="Dee"');
  });

  it("lists drafts newest first", async () => {
    const html = await (await get("/quotes")).text();
    expect(html.indexOf("Hanson")).toBeGreaterThan(-1);
    expect(html.indexOf("Maci")).toBeLessThan(html.indexOf("Hanson"));
  });
});
