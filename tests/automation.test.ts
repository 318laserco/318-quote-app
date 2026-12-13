import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runAutomation, type Extract } from "../src/lib/inbox/auto-draft";
import { classifyEmail, trimQuoted } from "../src/lib/inbox/graph";
import { listInbound } from "../src/lib/inbox/messages";
import { signatureFor } from "../src/lib/inbox/messenger";
import { getState } from "../src/lib/inbox/sync-state";
import { listDrafts } from "../src/lib/quotes/store";
import type { ExtractedRequest } from "../src/lib/quotes/extract";
import { app } from "../src/index";
import { makeFakeSs, seedPricingDb } from "./fixtures/services";
import { createTestEnv, ownerSession, request } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
let owner: string;
const realFetch = globalThis.fetch;
const fakeSs = makeFakeSs(realFetch, []);
const GRAPH = "https://graph.microsoft.com/v1.0";

/** The inbox Microsoft Graph serves, page by page. Tests push messages onto it. */
let inbox: Record<string, unknown>[] = [];
let graphCalls: string[] = [];
let tokenCalls = 0;

function fakeServices(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname === "login.microsoftonline.com") {
    tokenCalls++;
    const form = new URLSearchParams(String(init?.body));
    if (form.get("client_secret") !== "ms-secret" || form.get("grant_type") !== "client_credentials") return Promise.resolve(Response.json({ error: "invalid_client" }, { status: 401 }));
    return Promise.resolve(Response.json({ access_token: "graph-token", expires_in: 3600 }));
  }
  if (url.hostname === "graph.microsoft.com") {
    graphCalls.push(url.href);
    if (new Headers(init?.headers).get("authorization") !== "Bearer graph-token") return Promise.resolve(new Response("", { status: 401 }));
    // First page: two messages and a nextLink; second page: the rest and a deltaLink. A deltaLink call returns only new mail.
    const page = url.searchParams.get("page");
    const seen = Number(url.searchParams.get("seen") ?? 0);
    if (url.searchParams.has("$deltatoken")) {
      const fresh = inbox.slice(Number(url.searchParams.get("$deltatoken")));
      return Promise.resolve(Response.json({ value: fresh, "@odata.deltaLink": `${GRAPH}/users/x/mailFolders/inbox/messages/delta?$deltatoken=${inbox.length}` }));
    }
    if (!page) return Promise.resolve(Response.json({ value: inbox.slice(0, 2), "@odata.nextLink": `${GRAPH}/users/x/mailFolders/inbox/messages/delta?page=2&seen=2` }));
    return Promise.resolve(Response.json({ value: inbox.slice(seen), "@odata.deltaLink": `${GRAPH}/users/x/mailFolders/inbox/messages/delta?$deltatoken=${inbox.length}` }));
  }
  if (url.hostname === "graph.facebook.com") return Promise.resolve(Response.json({ first_name: "Jo", last_name: "Bayou" }));
  return fakeSs(input, init);
}

/** A stand-in for Claude: reads "N <color> hoodies" and treats "invoice" mail as not a quote. */
const extractCalls: { from: string; body: string }[] = [];
const fakeExtract: Extract = async (_key, message) => {
  extractCalls.push({ from: message.from, body: message.body });
  if (/boom/.test(message.body)) throw new Error("AI timed out");
  const match = message.body.match(/(\d+)\s+(black|sport grey)\s+hoodies/i);
  const base: ExtractedRequest = { isQuoteRequest: false, customerName: "", mode: "order", items: [], questions: [], askedAboutTurnaround: false, summary: "An invoice." };
  if (!match) return base;
  return {
    ...base,
    isQuoteRequest: true,
    summary: "Wants hoodies.",
    items: [{ kind: "garment", description: "hoodies", brand: "Gildan", style: "18500", color: match[2]!.replace(/\b\w/g, (ch) => ch.toUpperCase()), locations: 1, sizes: [], quantity: Number(match[1]) }],
    askedAboutTurnaround: /how long/i.test(message.body),
  };
};

const mail = (id: string, from: string, body: string, extra: Record<string, unknown> = {}) => ({
  id, subject: `Subject ${id}`, from: { emailAddress: { name: `Name ${id}`, address: from } }, receivedDateTime: new Date().toISOString(),
  body: { contentType: "text", content: body }, webLink: `https://outlook.office365.com/owa/?ItemID=${id}`, conversationId: `conv-${id}`, inferenceClassification: "focused", ...extra,
});

const post = (path: string, form: Record<string, string>) => request(t.env, "POST", path, { cookie: owner, form });

beforeAll(async () => {
  t = await createTestEnv();
  owner = await ownerSession(t.env);
  vi.stubGlobal("fetch", fakeServices);
  await seedPricingDb(t.env.PRICING_DB!);
  for (const [name, value] of Object.entries({ SS_ACCOUNT_NUMBER: "12345", SS_API_KEY: "ss-test-key", ANTHROPIC_API_KEY: "sk-test", MS_TENANT_ID: "tenant-1", MS_CLIENT_ID: "client-1", MS_CLIENT_SECRET: "ms-secret", META_APP_SECRET: "meta-secret", META_VERIFY_TOKEN: "verify-me", META_PAGE_ACCESS_TOKEN: "page-token" })) {
    expect(await post(`/settings/suppliers/${name}`, { value })).toHaveProperty("status", 303);
  }
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await t?.dispose();
});
beforeEach(() => {
  graphCalls = [];
  extractCalls.length = 0;
});

describe("email helpers", () => {
  it("keeps only what the customer just wrote", () => {
    expect(trimQuoted("Need 20 shirts\n\nOn Mon, Dec 8, 2026 at 9:00 AM Shop <a@b.c> wrote:\n> old stuff")).toBe("Need 20 shirts");
    expect(trimQuoted("Hi\n-----Original Message-----\nFrom: x")).toBe("Hi");
    expect(trimQuoted("How much for 12 hats?\n\nYOUR ACCOUNT HELP CENTER\nTo respond to this text message, reply to this email or visit Google Voice.")).toBe("How much for 12 hats?");
  });

  it("sorts customers from automated mail, the team and Google Voice texts", () => {
    const m = (address: string, inferenceClassification = "focused") => ({ id: "1", from: { emailAddress: { address } }, inferenceClassification });
    expect(classifyEmail(m("maci@example.test"), "318laserco.com")).toEqual({ channel: "email", skip: null });
    expect(classifyEmail(m("hayden@318laserco.com"), "318laserco.com").skip).toMatch(/own team/);
    expect(classifyEmail(m("no-reply@shop.test"), "318laserco.com").skip).toMatch(/Automated/);
    expect(classifyEmail(m("orders@ssactivewear.com"), "318laserco.com").skip).toMatch(/Automated/);
    expect(classifyEmail(m("maci@example.test", "other"), "318laserco.com").skip).toMatch(/Other/);
    expect(classifyEmail(m("13185550123.15550001111.abc@txt.voice.google.com", "other"), "318laserco.com")).toEqual({ channel: "sms", skip: null });
  });
});

describe("automatic drafting", () => {
  it("does nothing while it is off", async () => {
    const summary = await runAutomation(t.env, Date.now(), { extract: fakeExtract });
    expect(summary.skippedReason).toMatch(/off/);
    expect(tokenCalls).toBe(0);
  });

  it("only an owner-saved setting turns it on, and it's audited", async () => {
    const page = await (await request(t.env, "GET", "/settings/automation", { cookie: owner })).text();
    expect(page).toContain("/webhooks/messenger");
    expect(await post("/settings/automation", { emailEnabled: "on", mailbox: "318laser@318laserco.com", messengerEnabled: "on", dailyAiLimit: "4" })).toHaveProperty("status", 303);
    const audit = await t.env.DB.prepare("SELECT details_json FROM audit_log WHERE action = 'settings.update' AND entity_id = 'automation'").first<{ details_json: string }>();
    expect(JSON.parse(audit!.details_json).after.emailEnabled).toBe(true);
  });

  it("drafts quotes from new email and texts, skips the rest, and never re-reads a message", async () => {
    inbox = [
      mail("a", "maci@example.test", "Hi! We need 40 black hoodies. How long does it take?\n\nOn Mon someone wrote:\n> old"),
      mail("b", "billing@vendor.test", "Your invoice is attached."),
      mail("c", "no-reply@vendor.test", "Your package shipped."),
      mail("d", "13185550123.15550001111.abc@txt.voice.google.com", "Can I get 12 sport grey hoodies\n\nYOUR ACCOUNT HELP CENTER", { from: { emailAddress: { name: "(318) 555-0123", address: "13185550123.15550001111.abc@txt.voice.google.com" } }, subject: "New text message from (318) 555-0123", inferenceClassification: "other" }),
    ];
    const summary = await runAutomation(t.env, Date.now() + 1000, { extract: fakeExtract });
    expect(summary).toMatchObject({ emailsSaved: 4, drafted: 2, notQuote: 1, failed: 0 });
    expect(graphCalls[0]).toContain("receivedDateTime");
    expect(extractCalls.map((c) => c.body)).not.toContain("Your package shipped.");
    expect(extractCalls[0]!.body).not.toContain("old");

    const drafts = await listDrafts(t.env);
    const email = drafts.find((d) => d.channel === "email")!;
    expect(email.customerEmail).toBe("maci@example.test");
    expect(email.sourceLink).toContain("outlook.office365.com");
    expect(email.draftText).toContain("For 40 black hoodies");
    expect(email.draftText).toContain("7 to 10 business days");
    expect(email.status).not.toBe("approved");
    const sms = drafts.find((d) => d.channel === "sms")!;
    expect(sms.subject).toBe("Text from (318) 555-0123");
    expect(sms.draftText.trim().endsWith("Thanks!")).toBe(true);

    const rows = await listInbound(t.env);
    expect(rows.find((r) => r.externalId === "c")).toMatchObject({ status: "skipped" });
    expect(rows.find((r) => r.externalId === "b")).toMatchObject({ status: "not_quote" });

    // The next run continues from the saved delta link and finds nothing new to read.
    expect(await getState(t.env, "email.delta")).toContain("$deltatoken=4");
    extractCalls.length = 0;
    const again = await runAutomation(t.env, Date.now() + 2000, { extract: fakeExtract });
    expect(again).toMatchObject({ emailsSaved: 0, drafted: 0 });
    expect(extractCalls).toHaveLength(0);
  });

  it("records a failure without stopping and lets someone retry it", async () => {
    inbox.push(mail("e", "boom@example.test", "boom 10 black hoodies"));
    const summary = await runAutomation(t.env, Date.now() + 3000, { extract: fakeExtract });
    expect(summary).toMatchObject({ emailsSaved: 1, failed: 1 });
    const failed = (await listInbound(t.env)).find((r) => r.externalId === "e")!;
    expect(failed).toMatchObject({ status: "failed", note: "AI timed out" });
    const page = await (await request(t.env, "GET", `/inbox/${failed.id}`, { cookie: owner })).text();
    expect(page).toContain("Have the AI read it again");
    expect(await post(`/inbox/${failed.id}/retry`, {})).toHaveProperty("status", 303);
    expect((await listInbound(t.env)).find((r) => r.externalId === "e")!.status).toBe("pending");
  });

  it("stops reading once the daily AI limit is used up", async () => {
    // Limit is 4: three reads so far, then the retried message fails again and makes four.
    expect(await runAutomation(t.env, Date.now() + 4000, { extract: fakeExtract })).toMatchObject({ failed: 1 });
    extractCalls.length = 0;
    inbox.push(mail("f", "late@example.test", "20 black hoodies please"));
    const summary = await runAutomation(t.env, Date.now() + 5000, { extract: fakeExtract });
    expect(summary).toMatchObject({ emailsSaved: 1, skippedReason: "Daily AI limit reached." });
    expect(extractCalls).toHaveLength(0);
    const logged = await t.env.DB.prepare("SELECT COUNT(*) AS n FROM error_log WHERE source = 'auto_draft.daily_limit'").first<{ n: number }>();
    await runAutomation(t.env, Date.now() + 6000, { extract: fakeExtract });
    expect((await t.env.DB.prepare("SELECT COUNT(*) AS n FROM error_log WHERE source = 'auto_draft.daily_limit'").first<{ n: number }>())!.n).toBe(logged!.n);
    expect(await post("/settings/automation", { emailEnabled: "on", mailbox: "318laser@318laserco.com", messengerEnabled: "on", dailyAiLimit: "150" })).toHaveProperty("status", 303);
  });
});

describe("Messenger webhook", () => {
  const hook = async (body: unknown, signature?: string) => {
    const raw = JSON.stringify(body);
    return app.request("/webhooks/messenger", {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature ?? (await signatureFor("meta-secret", raw)) },
      body: raw,
    }, t.env);
  };
  const event = (mid: string, text: string, timestamp: number, extra: Record<string, unknown> = {}) => ({
    object: "page", entry: [{ id: "PAGE1", messaging: [{ sender: { id: "4455" }, recipient: { id: "PAGE1" }, timestamp, message: { mid, text, ...extra } }] }],
  });

  it("answers Meta's verification only with the right token", async () => {
    const ok = await app.request("/webhooks/messenger?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345", {}, t.env);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await app.request("/webhooks/messenger?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=12345", {}, t.env);
    expect(bad.status).toBe(403);
  });

  it("rejects unsigned or wrongly signed posts", async () => {
    expect((await hook(event("m0", "40 black hoodies", Date.now()), "sha256=deadbeef")).status).toBe(401);
    expect((await listInbound(t.env)).some((r) => r.channel === "messenger")).toBe(false);
  });

  it("waits until the customer stops typing, then drafts one quote from all their messages", async () => {
    const start = Date.now();
    expect((await hook(event("m1", "Hey there", start))).status).toBe(200);
    expect((await hook(event("m2", "I need 30 black hoodies", start + 5000))).status).toBe(200);
    expect((await hook(event("m3", "echo from page", start + 6000, { is_echo: true }))).status).toBe(200);
    expect((await hook(event("m2", "I need 30 black hoodies", start + 5000))).status).toBe(200); // Meta retry
    await runAutomation(t.env, start + 20_000, { extract: fakeExtract }); // also drafts the waiting email from the limit test
    expect((await listDrafts(t.env)).some((d) => d.channel === "messenger")).toBe(false);
    extractCalls.length = 0;
    const later = await runAutomation(t.env, start + 60_000, { extract: fakeExtract });
    expect(later.drafted).toBe(1);
    expect(extractCalls).toEqual([{ from: "Jo Bayou", body: "Hey there\n\nI need 30 black hoodies" }]);
    const draft = (await listDrafts(t.env)).find((d) => d.channel === "messenger")!;
    expect(draft.customerName).toBe("Jo Bayou");
    expect(draft.draftText).toMatch(/^Hi Jo,/);
    expect(draft.draftText.trim().endsWith("Thanks!")).toBe(true);
  });

  it("lists everything on the incoming messages page", async () => {
    const html = await (await request(t.env, "GET", "/inbox", { cookie: owner })).text();
    expect(html).toContain("Draft made");
    expect(html).toContain("Messenger");
    expect(html).toContain("Text");
    expect(html).toContain("Jo Bayou");
  });
});
