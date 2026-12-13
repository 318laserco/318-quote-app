import { customerUnitPrice, findTier, tierLabel, type PricingSettings } from "../pricing/price-sheet";
import type { StyleLookup } from "../suppliers/ss-activewear";
import { sortSizes } from "./sizes";

/**
 * The quote engine. Deterministic: given the Price Sheet rules and S&S costs it always produces
 * the same prices, and anything it can't price is flagged for a person instead of guessed.
 *
 * Quantity rule (from the owner, 2026-12-13): in an order, every garment combines into one
 * quantity for the tier, and hats combine separately. When a customer asks for prices on
 * alternatives ("short sleeve, long sleeve or sweatshirt?"), each option is priced at its own
 * quantity because they won't all be ordered.
 *
 * The result holds customer prices only. Supplier costs stay inside this function.
 */

export type ItemKind = "garment" | "hat";

export type QuoteItem = {
  kind: ItemKind;
  /** How the customer described it, used in the reply ("heavy cotton hoodies"). */
  description: string;
  brand: string;
  style: string;
  color: string;
  /** 1 or 2; null when the customer didn't say. */
  locations: number | null;
  /** Size breakdown, when given. */
  sizes: { size: string; qty: number }[];
  /** Total pieces when there is no size breakdown. Ignored when sizes are given. */
  quantity: number | null;
};

export type QuoteRequest = { mode: "order" | "options"; items: QuoteItem[] };

export type PriceBand = { sizes: string[]; unitPrice: number; quantity: number | null };

export type QuoteLine = {
  description: string;
  brand: string;
  style: string;
  color: string;
  kind: ItemKind;
  quantity: number | null;
  locations: number;
  tier: string | null;
  /** Price per piece by size group, smallest sizes first. Empty when the line couldn't be priced. */
  bands: PriceBand[];
  /** Line total, when every requested size has a price. */
  total: number | null;
  priced: boolean;
  flags: string[];
};

export type QuoteResult = {
  status: "ready" | "needs_review";
  mode: "order" | "options";
  garmentQuantity: number;
  hatQuantity: number;
  lines: QuoteLine[];
  /** Sum of line totals in an order, when every line has a total. Before tax. */
  subtotal: number | null;
  flags: string[];
};

export type EngineDeps = {
  pricing: PricingSettings | null;
  lookup: (item: QuoteItem) => Promise<StyleLookup>;
  /** Orders above this many pieces go to management review (AI settings). */
  reviewAboveQuantity: number;
  /** Optional extra margin floor on top of the Price Sheet. null = the Price Sheet is the floor. */
  minimumMarginPercent: number | null;
};

const roundCents = (value: number) => Math.round(value * 100) / 100;

export function itemQuantity(item: QuoteItem): number | null {
  if (item.sizes.length) return item.sizes.reduce((total, s) => total + s.qty, 0);
  return item.quantity && item.quantity > 0 ? item.quantity : null;
}

export async function priceQuote(request: QuoteRequest, deps: EngineDeps): Promise<QuoteResult> {
  const quoteFlags: string[] = [];
  if (!request.items.length) quoteFlags.push("No items to price.");
  if (!deps.pricing) quoteFlags.push("The Price Sheet's pricing couldn't be read, so nothing was priced.");

  // Look up every item first: S&S knows whether a style is headwear, which decides its quantity group.
  const lookups = await Promise.all(request.items.map(async (item) => {
    try {
      return await deps.lookup(item);
    } catch {
      return { found: false, reason: "S&S couldn't be reached to check cost and stock." } as StyleLookup;
    }
  }));
  const kinds: ItemKind[] = request.items.map((item, i) => {
    const lookup = lookups[i]!;
    return lookup.found && lookup.headwear ? "hat" : item.kind;
  });
  const groupTotal = (kind: ItemKind) => request.items.reduce((total, item, i) => total + (kinds[i] === kind ? itemQuantity(item) ?? 0 : 0), 0);
  const garmentQuantity = groupTotal("garment");
  const hatQuantity = groupTotal("hat");

  const lines: QuoteLine[] = request.items.map((item, i) => {
    const lookup = lookups[i]!;
    const kind = kinds[i]!;
    const quantity = itemQuantity(item);
    const flags: string[] = [];
    const base = { description: item.description || `${item.brand} ${item.style}`.trim(), brand: item.brand, style: item.style, color: item.color, kind, quantity, locations: item.locations ?? 1, tier: null as string | null };
    const unpriced = (): QuoteLine => ({ ...base, bands: [], total: null, priced: false, flags });

    if (!lookup.found) flags.push(lookup.reason);
    if (quantity === null) flags.push("Quantity is missing.");
    if (item.locations === null) flags.push("Number of print locations wasn't given; priced as 1 location. Confirm before sending.");
    else if (item.locations !== 1 && item.locations !== 2) flags.push("The Price Sheet only covers 1 or 2 print locations.");
    if (!deps.pricing || !lookup.found || quantity === null || (item.locations !== null && item.locations !== 1 && item.locations !== 2)) return unpriced();

    const pricing = deps.pricing;
    const tierQuantity = request.mode === "order" ? (kind === "hat" ? hatQuantity : garmentQuantity) : quantity;
    const tier = findTier(pricing, tierQuantity);
    if (!tier) {
      flags.push("No Price Sheet tier matches this quantity.");
      return unpriced();
    }
    base.tier = tierLabel(tier);
    const locations = item.locations ?? 1;

    // Price every size available in this color, so the reply can say "S–XL $27.50, 2XL $30.50".
    const priceBySize = new Map<string, number>();
    let underMargin = false;
    for (const variant of lookup.variants) {
      const price = customerUnitPrice(pricing, tier, variant.cost, locations);
      if (price === null) continue;
      if (deps.minimumMarginPercent !== null && ((price - variant.cost) / price) * 100 < deps.minimumMarginPercent) {
        underMargin = true;
        continue;
      }
      priceBySize.set(variant.size, price);
    }
    if (locations === 2 && !priceBySize.size && lookup.variants.length) flags.push("The Price Sheet has no second-location rule for this quantity tier.");
    if (underMargin) flags.push("Some sizes come out under the minimum margin setting and were left unpriced.");

    let total: number | null = null;
    let bands: PriceBand[];
    if (item.sizes.length) {
      const stock = new Map(lookup.variants.map((v) => [v.size, v.stock]));
      let missing = false;
      for (const s of item.sizes) {
        if (!priceBySize.has(s.size)) {
          missing = true;
          flags.push(stock.has(s.size) ? `Size ${s.size} couldn't be priced.` : `Size ${s.size} isn't made in this style and color.`);
        } else if ((stock.get(s.size) ?? 0) < s.qty) {
          flags.push(`Only ${stock.get(s.size) ?? 0} in stock at S&S in size ${s.size} (${s.qty} wanted).`);
        }
      }
      bands = groupBands(item.sizes.filter((s) => priceBySize.has(s.size)).map((s) => ({ size: s.size, qty: s.qty, price: priceBySize.get(s.size)! })));
      if (!missing) total = roundCents(item.sizes.reduce((sum, s) => sum + s.qty * priceBySize.get(s.size)!, 0));
    } else {
      bands = groupBands(lookup.variants.filter((v) => priceBySize.has(v.size)).map((v) => ({ size: v.size, qty: null, price: priceBySize.get(v.size)! })));
    }
    if (!bands.length) return unpriced();
    return { ...base, bands, total, priced: true, flags };
  });

  const ordered = garmentQuantity + hatQuantity;
  if (request.mode === "order" && ordered > deps.reviewAboveQuantity) quoteFlags.push(`Large order (${ordered} pieces): needs management review before sending.`);
  const subtotal = request.mode === "order" && lines.length && lines.every((line) => line.total !== null)
    ? roundCents(lines.reduce((sum, line) => sum + line.total!, 0))
    : null;
  const allPriced = lines.length > 0 && lines.every((line) => line.priced);
  const anyFlags = quoteFlags.length > 0 || lines.some((line) => line.flags.length > 0);
  return { status: allPriced && !anyFlags ? "ready" : "needs_review", mode: request.mode, garmentQuantity, hatQuantity, lines, subtotal, flags: quoteFlags };
}

/** Groups neighbouring sizes that share a price: S, M, L, XL at $27.50 become one band. */
function groupBands(sizes: { size: string; qty: number | null; price: number }[]): PriceBand[] {
  const bands: PriceBand[] = [];
  for (const s of sortSizes(sizes, (x) => x.size)) {
    const last = bands[bands.length - 1];
    if (last && last.unitPrice === s.price) {
      last.sizes.push(s.size);
      if (last.quantity !== null && s.qty !== null) last.quantity += s.qty;
    } else {
      bands.push({ sizes: [s.size], unitPrice: s.price, quantity: s.qty });
    }
  }
  return bands;
}

export function bandLabel(band: PriceBand): string {
  if (band.sizes.length === 1) return band.sizes[0]!;
  return `${band.sizes[0]}–${band.sizes[band.sizes.length - 1]}`;
}
