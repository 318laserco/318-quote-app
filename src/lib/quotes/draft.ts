import { bandLabel, type QuoteLine, type QuoteResult } from "./engine";

/**
 * Writes the reply an employee reviews. Every price and total in it comes from the engine's
 * result; nothing here computes a price except adding sales tax at the owner's configured rate.
 *
 * The wording follows how 318 already answers quote emails: short, friendly, one sentence per item,
 * "you'd be looking at $27.50 each", larger sizes called out, "Thanks," and the shop signature.
 */

export type ReplySettings = {
  signature: string;
  closingSentence: string;
  turnaroundSentence: string;
  salesTaxPercent: number | null;
};

export type DraftInput = {
  customerName: string;
  result: QuoteResult;
  /** Questions for missing details, from the employee or the AI reading. Never prices. */
  questions: string[];
  askedAboutTurnaround: boolean;
  /** Messenger and text replies are chat messages: no email signature block. */
  channel?: "manual" | "email" | "messenger" | "sms";
};

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const dollars = (value: number) => money.format(value);

function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return /^[\p{L}'-]{1,40}$/u.test(first) ? first : "";
}

function joinList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function itemName(line: QuoteLine): string {
  const what = line.description.trim() || `${line.brand} ${line.style}`.trim();
  const words = new Set(what.toLowerCase().split(/[^a-z0-9]+/));
  const mentionsColor = line.color.toLowerCase().split(/[^a-z0-9]+/).some((word) => word && words.has(word));
  return line.color && !mentionsColor ? `${line.color.toLowerCase()} ${what}` : what;
}

function lineSentence(line: QuoteLine): string {
  const name = itemName(line);
  const where = line.locations === 2 ? " with printing in 2 locations" : "";
  const subject = line.quantity ? `For ${line.quantity} ${name}${where}` : `For the ${name}${where}`;
  const [first, ...rest] = line.bands;
  if (!first) return `For the ${name}, I'm getting exact pricing together and will follow up shortly.`;
  if (!rest.length) return `${subject}, you'd be looking at ${dollars(first.unitPrice)} each!`;
  const others = rest.map((band) => `${dollars(band.unitPrice)} for ${bandLabel(band)}`);
  return `${subject}, you'd be looking at ${dollars(first.unitPrice)} each for ${bandLabel(first)} and ${joinList(others)}!`;
}

export function composeDraft(input: DraftInput, settings: ReplySettings): string {
  const { result } = input;
  const name = firstName(input.customerName);
  const paragraphs: string[] = [name ? `Hi ${name},` : "Hello,"];

  if (result.mode === "options" && result.lines.length > 1) paragraphs.push("Here's the pricing for each option:");
  paragraphs.push(result.lines.map((line) => (line.priced ? lineSentence(line) : `For the ${itemName(line)}, I'm getting exact pricing together and will follow up shortly.`)).join("\n\n"));

  if (result.mode === "order" && result.subtotal !== null) {
    if (settings.salesTaxPercent !== null) {
      const withTax = Math.round(result.subtotal * (1 + settings.salesTaxPercent / 100) * 100) / 100;
      paragraphs.push(`You'd be looking at about ${dollars(withTax)} for your total! That price includes taxes.`);
    } else {
      paragraphs.push(`That brings your total to ${dollars(result.subtotal)} plus tax.`);
    }
  }

  const questions = input.questions.map((q) => q.trim()).filter((q) => q && !/\$|\bprice|\bcost/i.test(q));
  if (questions.length) paragraphs.push(questions.join(" "));
  if (input.askedAboutTurnaround && settings.turnaroundSentence.trim()) paragraphs.push(settings.turnaroundSentence.trim());
  if (settings.closingSentence.trim() && result.lines.some((line) => line.priced)) paragraphs.push(settings.closingSentence.trim());
  paragraphs.push(input.channel === "messenger" || input.channel === "sms" ? "Thanks!" : `Thanks,\n\n${settings.signature.trim()}`);
  return paragraphs.filter(Boolean).join("\n\n");
}
