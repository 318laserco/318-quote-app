/** Size names, normalised the way S&S writes them, and sorted the way a size run reads. */

const ALIASES: Record<string, string> = {
  "extra small": "XS", xsmall: "XS", "x-small": "XS",
  small: "S", sm: "S",
  medium: "M", med: "M", md: "M",
  large: "L", lg: "L",
  "extra large": "XL", xlarge: "XL", "x-large": "XL",
  xxl: "2XL", "2x": "2XL", "2xl": "2XL", "xx-large": "2XL", xxlarge: "2XL",
  xxxl: "3XL", "3x": "3XL", "3xl": "3XL",
  xxxxl: "4XL", "4x": "4XL", "4xl": "4XL",
  "5x": "5XL", "5xl": "5XL",
  "6x": "6XL", "6xl": "6XL",
  osfa: "OSFA", osfm: "OSFM", "one size": "OSFA", adjustable: "Adjustable",
};

export function normalizeSize(raw: string): string {
  const value = raw.trim().replace(/\s+/g, " ");
  const lower = value.toLowerCase().replace(/\.$/, "");
  if (ALIASES[lower]) return ALIASES[lower]!;
  const youth = lower.match(/^(?:youth|y)[ -]?(xs|s|m|l|xl|small|medium|large)$/);
  if (youth) return `Y${normalizeSize(youth[1]!)}`;
  if (/^\d{1,2}t$/.test(lower)) return lower.toUpperCase();
  return value.toUpperCase();
}

const ORDER = ["NB", "6M", "12M", "18M", "24M", "2T", "3T", "4T", "5T", "5/6T", "YXS", "YS", "YM", "YL", "YXL", "XS", "S", "M", "L", "XL", "2XL", "3XL", "4XL", "5XL", "6XL", "OSFA", "OSFM", "Adjustable"];

export function sizeRank(size: string): number {
  const index = ORDER.indexOf(normalizeSize(size));
  return index === -1 ? ORDER.length : index;
}

export function sortSizes<T>(items: T[], size: (item: T) => string): T[] {
  return [...items].sort((a, b) => sizeRank(size(a)) - sizeRank(size(b)) || size(a).localeCompare(size(b)));
}

export class SizeParseError extends Error {}

/**
 * Reads a size breakdown typed by an employee, such as "S 1, M 6, L 7, XL 5, 2XL 1" or "M:6 / L:7".
 * Repeated sizes are added together.
 */
export function parseSizeBreakdown(text: string): { size: string; qty: number }[] {
  const parts = text.split(/[,;\n/]+/).map((part) => part.trim()).filter(Boolean);
  const totals = new Map<string, number>();
  for (const part of parts) {
    const sizeFirst = part.match(/^([A-Za-z0-9][A-Za-z0-9 \-]*?)\s*[:=x×-]?\s*(\d{1,6})$/);
    const qtyFirst = part.match(/^(\d{1,6})(?:\s*[x×-]\s*|\s+)(\d*[A-Za-z][A-Za-z0-9 \-]*)$/);
    const match = sizeFirst ? { size: sizeFirst[1]!, qty: sizeFirst[2]! } : qtyFirst ? { size: qtyFirst[2]!, qty: qtyFirst[1]! } : null;
    if (!match) throw new SizeParseError(`Couldn't read "${part}". Write sizes like "S 2, M 6, XL 1".`);
    const qty = Number(match.qty);
    if (qty < 1) continue;
    const size = normalizeSize(match.size);
    totals.set(size, (totals.get(size) ?? 0) + qty);
  }
  return sortSizes([...totals].map(([size, qty]) => ({ size, qty })), (s) => s.size);
}

export function formatSizeBreakdown(sizes: { size: string; qty: number }[]): string {
  return sizes.map((s) => `${s.size} ${s.qty}`).join(", ");
}
