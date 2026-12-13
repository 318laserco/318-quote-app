import { CATALOG, LIVE_PRICING, PRICE_SHEET_SCHEMA } from "./pricing";

/** Answers S&S API calls from the test catalog; everything else (the local D1 proxy) goes through. */
export function makeFakeSs(realFetch: typeof fetch, ssCalls: string[]) {
  return function fakeSs(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "api.ssactivewear.com") return realFetch(input, init);
    ssCalls.push(url.pathname + url.search);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Basic ${btoa("12345:ss-test-key")}`) return Promise.resolve(new Response("[]", { status: 401 }));
    const styleMatch = url.pathname.match(/^\/v2\/styles\/(.+)$/);
    if (styleMatch) {
      const key = decodeURIComponent(styleMatch[1]!).toLowerCase();
      const style = CATALOG[key];
      if (!style) return Promise.resolve(new Response("[]", { status: 404 }));
      const [brandName, styleName] = key.split(" ");
      return Promise.resolve(Response.json([{ partNumber: key, brandName, styleName, baseCategory: style.headwear ? "Headwear" : "T-Shirts" }]));
    }
    if (url.pathname === "/v2/products/") {
      const key = url.searchParams.get("partnumber")!;
      const [brandName, styleName] = key.split(" ");
      const products = Object.entries(CATALOG[key]!.colors).flatMap(([colorName, variants]) =>
        variants.map((v) => ({ brandName, styleName, sku: v.sku, colorName, sizeName: v.size, customerPrice: v.cost, qty: v.stock + 50, warehouses: [{ qty: v.stock, dropship: false }, { qty: 50, dropship: true }] })));
      return Promise.resolve(Response.json(products));
    }
    return Promise.resolve(Response.json([]));
  };
}

/** Creates the Price Sheet's tables in the test PRICING_DB and fills them with the live tiers. */
export async function seedPricingDb(db: D1Database) {
  for (const sql of PRICE_SHEET_SCHEMA) await db.prepare(sql).run();
  await db.prepare("INSERT OR REPLACE INTO pricing_settings (id, markup_percent, updated_at, second_location_initialized) VALUES (1, ?, 0, 1)").bind(LIVE_PRICING.markupPercent).run();
  for (const [i, tier] of LIVE_PRICING.tiers.entries()) {
    await db.prepare("INSERT OR REPLACE INTO quantity_pricing_tiers VALUES (?, ?, ?, ?, ?, ?)").bind(i, tier.minQty, tier.maxQty, Math.round(tier.addOn * 100), tier.secondLocationMethod, tier.secondLocationValue).run();
  }
}
