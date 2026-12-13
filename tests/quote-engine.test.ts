import { describe, expect, it } from "vitest";
import { customerUnitPrice, findTier, roundUpToHalfDollar, secondLocationAddOn } from "../src/lib/pricing/price-sheet";
import { composeDraft, type ReplySettings } from "../src/lib/quotes/draft";
import { priceQuote, type EngineDeps, type QuoteItem } from "../src/lib/quotes/engine";
import { parseSizeBreakdown, SizeParseError } from "../src/lib/quotes/sizes";
import { fakeLookup, LIVE_PRICING } from "./fixtures/pricing";

const deps = (over: Partial<EngineDeps> = {}): EngineDeps => ({ pricing: LIVE_PRICING, lookup: fakeLookup, reviewAboveQuantity: 500, minimumMarginPercent: null, ...over });
const item = (over: Partial<QuoteItem>): QuoteItem => ({ kind: "garment", description: "", brand: "Gildan", style: "18500", color: "Black", locations: 1, sizes: [], quantity: null, ...over });
const RUN = parseSizeBreakdown("S 1, M 6, L 7, XL 5, 2XL 1");
const REPLY: ReplySettings = { signature: "318laserco.com\n(318) 588-6549", closingSentence: "If that works for you, we'll get started on the artwork!", turnaroundSentence: "Our turnaround time is 7 to 10 business days!", salesTaxPercent: null };

describe("Price Sheet arithmetic", () => {
  it("rounds up to the next 50 cents like the Customer View", () => {
    expect(roundUpToHalfDollar(27.5)).toBe(27.5);
    expect(roundUpToHalfDollar(27.51)).toBe(28);
    expect(roundUpToHalfDollar(30.94)).toBe(31);
  });

  it("finds tiers by quantity and applies the second-location rule per tier", () => {
    expect(findTier(LIVE_PRICING, 10)?.addOn).toBe(10.22);
    expect(findTier(LIVE_PRICING, 40)?.addOn).toBe(4.3);
    expect(findTier(LIVE_PRICING, 5000)?.minQty).toBe(601);
    expect(findTier(LIVE_PRICING, 0)).toBeNull();
    expect(secondLocationAddOn(findTier(LIVE_PRICING, 5)!)).toBe(5);
    expect(secondLocationAddOn(findTier(LIVE_PRICING, 40)!)).toBeCloseTo(3.44);
  });

  it("prices cost × (1 + markup) + add-ons, and refuses what the sheet doesn't cover", () => {
    const tier = findTier(LIVE_PRICING, 40)!;
    expect(customerUnitPrice(LIVE_PRICING, tier, 11.6, 1)).toBe(27.5);
    expect(customerUnitPrice(LIVE_PRICING, tier, 11.6, 2)).toBe(31);
    expect(customerUnitPrice(LIVE_PRICING, tier, 11.6, 3)).toBeNull();
    expect(customerUnitPrice(LIVE_PRICING, { ...tier, secondLocationMethod: null, secondLocationValue: null }, 11.6, 2)).toBeNull();
    expect(customerUnitPrice(LIVE_PRICING, tier, 0, 1)).toBeNull();
  });
});

describe("size breakdowns", () => {
  it("reads the ways employees type sizes", () => {
    expect(parseSizeBreakdown("s 1, Medium:6\nL - 7; XL 5 / XXL 1")).toEqual(RUN);
    expect(parseSizeBreakdown("2 3T, 1 5T, YM 2")).toEqual([{ size: "3T", qty: 2 }, { size: "5T", qty: 1 }, { size: "YM", qty: 2 }]);
    expect(parseSizeBreakdown("M 2, M 3")).toEqual([{ size: "M", qty: 5 }]);
    expect(() => parseSizeBreakdown("lots of mediums")).toThrow(SizeParseError);
  });
});

describe("quote engine, on real requests from the inbox", () => {
  it("Restoration Xperts: 20 grey + 20 black hoodies combine to 40 and match the $27.50 / $30.50 quote", async () => {
    const result = await priceQuote({ mode: "order", items: [
      item({ description: "hoodies", color: "Sport Grey", sizes: RUN }),
      item({ description: "hoodies", color: "Black", sizes: RUN }),
    ] }, deps());
    expect(result.garmentQuantity).toBe(40);
    expect(result.status).toBe("ready");
    for (const line of result.lines) {
      expect(line.tier).toBe("36–50");
      expect(line.bands).toEqual([{ sizes: ["S", "M", "L", "XL"], unitPrice: 27.5, quantity: 19 }, { sizes: ["2XL"], unitPrice: 30.5, quantity: 1 }]);
      expect(line.total).toBe(553);
    }
    expect(result.subtotal).toBe(1106);
  });

  it("would have used the 11–25 tier if each color were priced alone (why combining matters)", async () => {
    const result = await priceQuote({ mode: "order", items: [item({ color: "Black", sizes: RUN })] }, deps());
    expect(result.lines[0]!.tier).toBe("11–25");
    expect(result.lines[0]!.bands[0]!.unitPrice).toBe(30.5);
  });

  it("NWLES: short sleeve, long sleeve or sweatshirt are options, each priced at 15", async () => {
    const result = await priceQuote({ mode: "options", items: [
      item({ description: "short sleeve shirts", style: "5000", color: "Kelly Green", quantity: 15 }),
      item({ description: "long sleeve shirts", style: "5400", color: "Kelly Green", quantity: 15 }),
      item({ description: "sweatshirts", style: "18000", color: "Kelly Green", quantity: 15 }),
    ] }, deps());
    expect(result.lines.map((l) => l.tier)).toEqual(["11–25", "11–25", "11–25"]);
    expect(result.lines.map((l) => l.bands.map((b) => b.unitPrice))).toEqual([[13, 16, 18], [18, 21, 23], [23, 26, 28]]);
    expect(result.subtotal).toBeNull();
    expect(result.status).toBe("ready");
  });

  it("hats are tiered on their own, even when the form calls them garments", async () => {
    const result = await priceQuote({ mode: "order", items: [
      item({ style: "5000", color: "Kelly Green", quantity: 30 }),
      item({ brand: "Richardson", style: "112", color: "Black/White", quantity: 5 }),
    ] }, deps());
    expect(result.garmentQuantity).toBe(30);
    expect(result.hatQuantity).toBe(5);
    expect(result.lines[0]!.tier).toBe("26–35");
    expect(result.lines[0]!.bands[0]!.unitPrice).toBe(10.5);
    expect(result.lines[1]!.kind).toBe("hat");
    expect(result.lines[1]!.tier).toBe("1–10");
    expect(result.lines[1]!.bands[0]!.unitPrice).toBe(19.5);
  });

  it("customer-supplied hats or unknown colors can't be priced and go to review", async () => {
    const result = await priceQuote({ mode: "order", items: [
      item({ kind: "hat", description: "hats she already has", brand: "", style: "", color: "", quantity: 5 }),
      item({ color: "grey", quantity: 12 }),
    ] }, deps());
    expect(result.status).toBe("needs_review");
    expect(result.lines.every((l) => !l.priced && l.bands.length === 0)).toBe(true);
    expect(result.lines[1]!.flags.join(" ")).toContain("isn't an S&S color name");
  });

  it("flags missing locations, 3+ locations, low stock and big orders instead of guessing", async () => {
    const noLocations = await priceQuote({ mode: "order", items: [item({ locations: null, quantity: 12 })] }, deps());
    expect(noLocations.lines[0]!.priced).toBe(true);
    expect(noLocations.status).toBe("needs_review");

    const three = await priceQuote({ mode: "order", items: [item({ locations: 3, quantity: 12 })] }, deps());
    expect(three.lines[0]!.priced).toBe(false);

    const lowStock = await priceQuote({ mode: "order", items: [item({ sizes: [{ size: "3XL", qty: 600 }] })] }, deps());
    expect(lowStock.lines[0]!.flags.join(" ")).toContain("in stock");
    expect(lowStock.flags.join(" ")).toContain("Large order");
  });

  it("prices two locations with the tier's second-location rule", async () => {
    const result = await priceQuote({ mode: "order", items: [item({ style: "18000", color: "Kelly Green", locations: 2, quantity: 4 })] }, deps());
    expect(result.lines[0]!.bands[0]!.unitPrice).toBe(31);
  });

  it("prices nothing when the Price Sheet can't be read", async () => {
    const result = await priceQuote({ mode: "order", items: [item({ quantity: 12 })] }, deps({ pricing: null }));
    expect(result.lines[0]!.priced).toBe(false);
    expect(result.status).toBe("needs_review");
  });

  it("an extra margin floor leaves sizes under it unpriced", async () => {
    const result = await priceQuote({ mode: "options", items: [item({ style: "5000", color: "Kelly Green", quantity: 15 })] }, deps({ minimumMarginPercent: 76 }));
    // $13 on a $2.90 cost clears 76%; $16 on $4.40 and $18 on $5.40 don't.
    expect(result.lines[0]!.bands.map((b) => b.unitPrice)).toEqual([13]);
    expect(result.lines[0]!.flags.join(" ")).toContain("minimum margin");
  });
});

describe("reply draft", () => {
  it("reads like 318's own replies and never shows supplier costs", async () => {
    const result = await priceQuote({ mode: "order", items: [
      item({ description: "grey hoodies", color: "Sport Grey", sizes: RUN }),
      item({ description: "black hoodies", color: "Black", sizes: RUN }),
    ] }, deps());
    const text = composeDraft({ customerName: "Maci", result, questions: [], askedAboutTurnaround: true }, REPLY);
    expect(text).toContain("Hi Maci,");
    expect(text).toContain("For 20 grey hoodies, you'd be looking at $27.50 each for S–XL and $30.50 for 2XL!");
    expect(text).toContain("That brings your total to $1,106.00 plus tax.");
    expect(text).toContain("Our turnaround time is 7 to 10 business days!");
    expect(text).toMatch(/Thanks,\n\n318laserco\.com/);
    expect(text).not.toContain("11.6");
    expect(text).not.toContain("13.1");
  });

  it("gives a total with tax when the owner sets a rate, and drops AI questions that mention prices", async () => {
    const result = await priceQuote({ mode: "order", items: [item({ color: "Black", sizes: RUN })] }, deps());
    const text = composeDraft({ customerName: "", result, questions: ["What colors would you like?", "Is $20 each OK?"], askedAboutTurnaround: false }, { ...REPLY, salesTaxPercent: 10 });
    expect(text.startsWith("Hello,")).toBe(true);
    expect(text).toContain("about $");
    expect(text).toContain("What colors would you like?");
    expect(text).not.toContain("$20");
    expect(text).not.toContain("turnaround");
  });

  it("says pricing is coming for anything the engine couldn't price", async () => {
    const result = await priceQuote({ mode: "order", items: [item({ description: "patches on her hats", brand: "", style: "", quantity: 5 })] }, deps());
    const text = composeDraft({ customerName: "Sarah Tripp", result, questions: [], askedAboutTurnaround: false }, REPLY);
    expect(text).toContain("For the black patches on her hats, I'm getting exact pricing together");
    expect(text).not.toContain("get started on the artwork");
  });
});
