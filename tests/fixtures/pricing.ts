import type { PricingSettings } from "../../src/lib/pricing/price-sheet";
import type { StyleLookup, VariantCost } from "../../src/lib/suppliers/ss-activewear";

/**
 * The Price Sheet's live configuration as seeded by its migration drizzle/0004_seed_current_pricing.sql
 * (100% markup, nine tiers). Tests read it through a real local D1 too, from the same values.
 */
export const LIVE_PRICING: PricingSettings = {
  markupPercent: 100,
  tiers: [
    { minQty: 1, maxQty: 10, addOn: 10.22, secondLocationMethod: "fixed", secondLocationValue: 5 },
    { minQty: 11, maxQty: 25, addOn: 7.2, secondLocationMethod: "fixed", secondLocationValue: 4 },
    { minQty: 26, maxQty: 35, addOn: 4.65, secondLocationMethod: "divide", secondLocationValue: 1.2 },
    { minQty: 36, maxQty: 50, addOn: 4.3, secondLocationMethod: "divide", secondLocationValue: 1.25 },
    { minQty: 51, maxQty: 100, addOn: 3.75, secondLocationMethod: "divide", secondLocationValue: 1.25 },
    { minQty: 101, maxQty: 200, addOn: 3.2, secondLocationMethod: "divide", secondLocationValue: 1.75 },
    { minQty: 201, maxQty: 400, addOn: 2.35, secondLocationMethod: "divide", secondLocationValue: 1.75 },
    { minQty: 401, maxQty: 600, addOn: 2, secondLocationMethod: "divide", secondLocationValue: 1.75 },
    { minQty: 601, maxQty: null, addOn: 2, secondLocationMethod: "divide", secondLocationValue: 1.75 },
  ],
};

export const PRICE_SHEET_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS pricing_settings (id integer PRIMARY KEY NOT NULL, markup_percent real NOT NULL, updated_at integer NOT NULL, second_location_initialized integer DEFAULT false NOT NULL)",
  "CREATE TABLE IF NOT EXISTS quantity_pricing_tiers (tier_order integer PRIMARY KEY NOT NULL, min_qty integer NOT NULL, max_qty integer, add_on_cents integer NOT NULL, second_location_method text, second_location_value real)",
];

/** Made-up S&S costs, chosen so the hoodie order reproduces the $27.50 / $30.50 quote 318 sent on 2026-12-08. */
const costs = (base: number, sizes: Record<string, number> = {}): VariantCost[] =>
  ["S", "M", "L", "XL", "2XL", "3XL"].map((size, i) => ({ size, sku: `SKU-${size}`, cost: sizes[size] ?? base, stock: 500 - i }));

export const CATALOG: Record<string, { headwear?: boolean; colors: Record<string, VariantCost[]> }> = {
  "gildan 18500": { colors: { "sport grey": costs(11.6, { "2XL": 13.1, "3XL": 14.6 }), black: costs(11.6, { "2XL": 13.1, "3XL": 14.6 }), "kelly green": costs(11.6, { "2XL": 13.1, "3XL": 14.6 }) } },
  "gildan 5000": { colors: { "kelly green": costs(2.9, { "2XL": 4.4, "3XL": 5.4 }) } },
  "gildan 5400": { colors: { "kelly green": costs(5.2, { "2XL": 6.7, "3XL": 7.7 }) } },
  "gildan 18000": { colors: { "kelly green": costs(7.8, { "2XL": 9.3, "3XL": 10.3 }) } },
  "richardson 112": { headwear: true, colors: { "black/white": [{ size: "OSFA", sku: "R112", cost: 4.5, stock: 900 }] } },
};

export async function fakeLookup(item: { brand: string; style: string; color: string }): Promise<StyleLookup> {
  const style = CATALOG[`${item.brand} ${item.style}`.toLowerCase()];
  if (!style) return { found: false, reason: `${item.brand} ${item.style} wasn't found at S&S.` };
  const variants = style.colors[item.color.toLowerCase()];
  if (!variants) return { found: false, reason: `"${item.color}" isn't an S&S color name.` };
  return { found: true, brand: item.brand, style: item.style, color: item.color, headwear: Boolean(style.headwear), variants: variants.map((v) => ({ ...v })) };
}
