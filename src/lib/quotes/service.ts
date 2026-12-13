import type { Env } from "../../env";
import type { Actor } from "../audit";
import { loadPricingSettings } from "../pricing/price-sheet";
import { getSettings } from "../settings";
import { lookupStyleColor, ssCredentials } from "../suppliers/ss-activewear";
import { composeDraft } from "./draft";
import { priceQuote, type QuoteItem, type QuoteRequest, type QuoteResult } from "./engine";
import type { ExtractedRequest } from "./extract";
import { normalizeSize } from "./sizes";
import { createDraft, type DraftChannel } from "./store";

/** Prices a request with the live Price Sheet rules and S&S costs. Shared by the form and automatic drafting. */
export async function priceRequest(env: Env, request: QuoteRequest): Promise<QuoteResult> {
  const [pricing, creds, ai, margins] = await Promise.all([
    loadPricingSettings(env),
    ssCredentials(env).catch(() => null),
    getSettings(env, "ai"),
    getSettings(env, "margins"),
  ]);
  return priceQuote(request, {
    pricing,
    reviewAboveQuantity: ai.flagForReviewAboveQuantity,
    minimumMarginPercent: margins.minimumMarginPercent,
    lookup: async (item) => {
      if (!creds) return { found: false, reason: "S&S keys aren't saved, so cost and stock can't be checked." };
      return lookupStyleColor(creds, item.brand, item.style, item.color);
    },
  });
}

export type DraftInput = {
  channel: DraftChannel;
  sourceLink: string;
  customerName: string;
  customerEmail: string;
  subject: string;
  customerMessage: string;
  request: QuoteRequest;
  questions: string[];
  askedAboutTurnaround: boolean;
};

/** Prices, writes the reply and saves it as a draft waiting for an employee. Returns the draft id. */
export async function draftQuote(env: Env, actor: Actor, input: DraftInput): Promise<number> {
  const result = await priceRequest(env, input.request);
  const replies = await getSettings(env, "quoteReplies");
  const draftText = composeDraft({ customerName: input.customerName, result, questions: input.questions, askedAboutTurnaround: input.askedAboutTurnaround, channel: input.channel }, replies);
  return createDraft(env, actor, { channel: input.channel, sourceLink: input.sourceLink, customerName: input.customerName, customerEmail: input.customerEmail, subject: input.subject, customerMessage: input.customerMessage, request: input.request, result, draftText });
}

/** Turns the AI's reading into a request for the engine. Every field is still checked by the engine. */
export function requestFromExtracted(extracted: ExtractedRequest): QuoteRequest {
  const items: QuoteItem[] = extracted.items.slice(0, 20).map((item) => ({
    kind: item.kind === "hat" ? "hat" : "garment",
    description: item.description.slice(0, 120),
    brand: item.brand.slice(0, 60),
    style: item.style.slice(0, 40),
    color: item.color.slice(0, 60),
    locations: item.locations && item.locations > 0 ? item.locations : null,
    sizes: item.sizes.filter((s) => Number.isInteger(s.qty) && s.qty > 0 && s.qty <= 100_000).map((s) => ({ size: normalizeSize(s.size), qty: s.qty })),
    quantity: item.quantity && item.quantity > 0 && item.quantity <= 100_000 ? item.quantity : null,
  }));
  return { mode: extracted.mode === "options" ? "options" : "order", items };
}
