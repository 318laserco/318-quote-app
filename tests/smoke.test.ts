import { afterAll, beforeAll, expect, it } from "vitest";
import { createTestEnv, request } from "./helpers";

let t: Awaited<ReturnType<typeof createTestEnv>>;
beforeAll(async () => { t = await createTestEnv(); });
afterAll(async () => { await t?.dispose(); });

it("serves health and redirects anonymous visitors to sign in", async () => {
  expect((await request(t.env, "GET", "/health")).status).toBe(200);
  const home = await request(t.env, "GET", "/");
  expect(home.status).toBe(303);
  expect(home.headers.get("location")).toBe("/login");
});

it("renders the sign-in page with security headers", async () => {
  const page = await request(t.env, "GET", "/login");
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<form method=\"post\" action=\"/login\">");
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(page.headers.get("cache-control")).toBe("no-store");
});
