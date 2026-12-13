import type { Env } from "../../env";

/**
 * Pricing rules owned by the Price Sheet (repo 318laserco/price-sheet, Worker 318-pricing).
 *
 * The markup %, quantity tiers and second-location rule are read live from the Price Sheet's own
 * D1 database (binding PRICING_DB), read-only. Nothing here stores or edits them, so changing a tier
 * in the Price Sheet changes every quote this app drafts.
 *
 * The arithmetic below mirrors the Price Sheet's calculator (app/pricing-lookup.tsx) exactly:
 *   price each = S&S cost × (1 + markup%) + first-location add-on [+ second-location add-on],
 *   rounded up to the next $0.50, as its Customer View shows customers.
 * The second-location add-on is either a fixed amount or the first-location add-on divided by a
 * divisor, per tier. If the Price Sheet's formula changes, change it here too (tests/pricing.test.ts
 * pins the current behaviour).
 */

export type SecondLocationMethod = "fixed" | "divide";
export type QuantityTier = { minQty: number; maxQty: number | null; addOn: number; secondLocationMethod: SecondLocationMethod | null; secondLocationValue: number | null };
export type PricingSettings = { markupPercent: number; tiers: QuantityTier[] };

export class PricingUnavailableError extends Error {}

type TierRow = { min_qty: number; max_qty: number | null; add_on_cents: number; second_location_method: string | null; second_location_value: number | null };

/** Reads the live Price Sheet settings. Returns null when they can't be read; callers send the quote to manual review. */
export async function loadPricingSettings(env: Env): Promise<PricingSettings | null> {
  if (!env.PRICING_DB) return null;
  try {
    const setting = await env.PRICING_DB.prepare("SELECT markup_percent FROM pricing_settings WHERE id = 1").first<{ markup_percent: number }>();
    if (!setting) return null;
    const rows = await env.PRICING_DB.prepare(
      "SELECT min_qty, max_qty, add_on_cents, second_location_method, second_location_value FROM quantity_pricing_tiers ORDER BY tier_order",
    ).all<TierRow>();
    const settings: PricingSettings = {
      markupPercent: setting.markup_percent,
      tiers: rows.results.map((row) => ({
        minQty: row.min_qty,
        maxQty: row.max_qty,
        addOn: row.add_on_cents / 100,
        secondLocationMethod: row.second_location_method === "fixed" || row.second_location_method === "divide" ? row.second_location_method : null,
        secondLocationValue: row.second_location_value,
      })),
    };
    return validTiers(settings) ? settings : null;
  } catch {
    return null;
  }
}

function validTiers(settings: PricingSettings): boolean {
  if (!Number.isFinite(settings.markupPercent) || settings.markupPercent < 0) return false;
  const tiers = [...settings.tiers].sort((a, b) => a.minQty - b.minQty);
  if (!tiers.length || tiers[0]!.minQty !== 1) return false;
  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i]!;
    if (!Number.isFinite(tier.addOn) || tier.addOn < 0) return false;
    if (i < tiers.length - 1 && (tier.maxQty === null || tiers[i + 1]!.minQty !== tier.maxQty + 1)) return false;
    if (i === tiers.length - 1 && tier.maxQty !== null) return false;
  }
  return true;
}

export function findTier(settings: PricingSettings, quantity: number): QuantityTier | null {
  if (!Number.isInteger(quantity) || quantity < 1) return null;
  return settings.tiers.find((tier) => quantity >= tier.minQty && (tier.maxQty === null || quantity <= tier.maxQty)) ?? null;
}

export function tierLabel(tier: QuantityTier): string {
  return tier.maxQty === null ? `${tier.minQty}+` : `${tier.minQty}–${tier.maxQty}`;
}

/** Same as the Price Sheet's secondAddOn(): null means "not configured for this tier". */
export function secondLocationAddOn(tier: QuantityTier): number | null {
  if (tier.secondLocationMethod === "fixed" && tier.secondLocationValue !== null) return tier.secondLocationValue;
  if (tier.secondLocationMethod === "divide" && tier.secondLocationValue !== null && tier.secondLocationValue > 0) return tier.addOn / tier.secondLocationValue;
  return null;
}

/** The Price Sheet's Customer View rounding: up to the next 50 cents. */
export function roundUpToHalfDollar(value: number): number {
  return Math.ceil((value - 1e-9) * 2) / 2;
}

/**
 * Price each, for one garment or hat, in dollars. Returns null when the Price Sheet has no rule for
 * the request (more than two locations, or no second-location rule in this tier).
 */
export function customerUnitPrice(settings: PricingSettings, tier: QuantityTier, supplierCost: number, locations: number): number | null {
  if (!Number.isFinite(supplierCost) || supplierCost <= 0) return null;
  if (locations !== 1 && locations !== 2) return null;
  const second = locations === 2 ? secondLocationAddOn(tier) : 0;
  if (second === null) return null;
  const markedUp = supplierCost * (1 + settings.markupPercent / 100);
  return roundUpToHalfDollar(markedUp + tier.addOn + second);
}
