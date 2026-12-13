import type { Env } from "../../env";
import { getSecret } from "../secrets";
import { normalizeSize, sortSizes } from "../quotes/sizes";

/**
 * Read-only S&S Activewear lookups for quoting: the cost and regular-warehouse stock of each size
 * of one style and color. Server-only. Costs from here must never reach a page, a log, the AI
 * prompt or a customer; only the prices computed from them do.
 *
 * Matching follows the Price Sheet's S&S lookup (318laserco/price-sheet app/api/ss-price/route.ts):
 * exact brand and style, exact color name, CustomerPrice as the cost, stock counted only in
 * non-dropship warehouses.
 */

const API_ROOT = "https://api.ssactivewear.com/v2";

export type VariantCost = { size: string; sku: string; cost: number; stock: number };
export type StyleLookup =
  | { found: true; brand: string; style: string; color: string; headwear: boolean; variants: VariantCost[] }
  | { found: false; reason: string };

export class SupplierNotConfiguredError extends Error {}

type StyleRecord = { partNumber?: string; brandName?: string; styleName?: string; baseCategory?: string };
type WarehouseRecord = { qty?: number; dropship?: boolean };
type ProductRecord = { brandName?: string; styleName?: string; sku?: string; colorName?: string; sizeName?: string; customerPrice?: number; qty?: number; warehouses?: WarehouseRecord[] };

const norm = (value: string | undefined) => (value ?? "").trim().toLocaleLowerCase("en-US");
const LAT_NAMES = ["lat", "lat apparel", "lat sportswear", "live & tell by lat"];
function brandMatches(apiBrand: string | undefined, requested: string) {
  if (norm(apiBrand) === norm(requested)) return true;
  return norm(requested) === "lat" && LAT_NAMES.includes(norm(apiBrand));
}

function regularStock(product: ProductRecord): number {
  if (Array.isArray(product.warehouses) && product.warehouses.length && product.warehouses.every((w) => typeof w.dropship === "boolean")) {
    return product.warehouses.filter((w) => w.dropship === false).reduce((total, w) => total + Number(w.qty || 0), 0);
  }
  return Number(product.qty || 0);
}

export type SsCredentials = { account: string; apiKey: string };

export async function ssCredentials(env: Env): Promise<SsCredentials | null> {
  const [account, apiKey] = await Promise.all([getSecret(env, "SS_ACCOUNT_NUMBER"), getSecret(env, "SS_API_KEY")]);
  return account && apiKey ? { account, apiKey } : null;
}

class SsHttpError extends Error {
  constructor(readonly status: number) { super(`S&S request failed (${status}).`); }
}

async function ssGet<T>(url: string, creds: SsCredentials): Promise<T> {
  const response = await fetch(url, { headers: { Accept: "application/json", Authorization: `Basic ${btoa(`${creds.account}:${creds.apiKey}`)}` } });
  if (!response.ok) throw new SsHttpError(response.status);
  return (await response.json()) as T;
}

async function findStyle(brand: string, style: string, creds: SsCredentials): Promise<StyleRecord | null> {
  let styles: StyleRecord[] = [];
  try {
    styles = await ssGet<StyleRecord[]>(`${API_ROOT}/styles/${encodeURIComponent(`${brand} ${style}`)}?fields=PartNumber,BrandName,StyleName,BaseCategory`, creds);
  } catch (error) {
    if (!(error instanceof SsHttpError) || error.status !== 404) throw error;
  }
  let match = styles.find((s) => brandMatches(s.brandName, brand) && norm(s.styleName) === norm(style));
  if (!match) {
    styles = await ssGet<StyleRecord[]>(`${API_ROOT}/styles?search=${encodeURIComponent(style)}&fields=PartNumber,BrandName,StyleName,BaseCategory`, creds);
    match = styles.find((s) => brandMatches(s.brandName, brand) && norm(s.styleName) === norm(style));
  }
  return match ?? null;
}

/** Looks up every size of one style in one color. Throws only for network or credential failures. */
export async function lookupStyleColor(creds: SsCredentials, brand: string, style: string, color: string): Promise<StyleLookup> {
  if (!brand.trim() || !style.trim()) return { found: false, reason: "Brand and style are needed to look up the garment." };
  if (!color.trim()) return { found: false, reason: "A color is needed to look up the garment." };
  const matched = await findStyle(brand, style, creds);
  if (!matched?.partNumber) return { found: false, reason: `${brand} ${style} wasn't found at S&S.` };
  const products = await ssGet<ProductRecord[]>(`${API_ROOT}/products/?partnumber=${encodeURIComponent(matched.partNumber)}`, creds);
  const ofStyle = products.filter((p) => brandMatches(p.brandName, brand) && norm(p.styleName) === norm(style) && p.sku && p.sizeName && typeof p.customerPrice === "number");
  const inColor = ofStyle.filter((p) => norm(p.colorName) === norm(color));
  if (!inColor.length) {
    const colors = [...new Set(ofStyle.map((p) => p.colorName ?? "").filter(Boolean))].sort();
    const sample = colors.slice(0, 20).join(", ");
    return { found: false, reason: `"${color}" isn't an S&S color name for ${brand} ${style}.${sample ? ` Colors include: ${sample}${colors.length > 20 ? ", …" : ""}.` : ""}` };
  }
  const variants = sortSizes(
    inColor.map((p) => ({ size: normalizeSize(p.sizeName!), sku: p.sku!, cost: p.customerPrice!, stock: regularStock(p) })),
    (v) => v.size,
  );
  const headwear = /headwear|cap|hat|beanie/i.test(matched.baseCategory ?? "");
  return { found: true, brand: matched.brandName ?? brand, style: matched.styleName ?? style, color: inColor[0]!.colorName ?? color, headwear, variants };
}
