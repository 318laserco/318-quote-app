import { z } from "zod";
import type { Env } from "../env";
import { audit, type Actor } from "./audit";

/** Product lines used for margin floors now and for pricing rules in Phase 1. */
export const PRODUCT_CATEGORIES = {
  tshirts: "Custom T-shirts",
  sweatshirts_hoodies: "Sweatshirts and hoodies",
  polos: "Polo shirts",
  embroidery: "Embroidery",
  embroidered_hats: "Embroidered hats",
  leather_patch_hats: "Leather patch hats",
  dtf_transfers: "DTF transfers",
  laser_engraving: "Laser engraving",
  banners_signs: "Banners and signs",
} as const;
export type ProductCategory = keyof typeof PRODUCT_CATEGORIES;
const productCategory = z.enum(Object.keys(PRODUCT_CATEGORIES) as [ProductCategory, ...ProductCategory[]]);

/**
 * Message categories that may one day be answered automatically, and the approval each needs.
 * "approval" categories can never be switched to automatic in this app.
 */
export const REPLY_CATEGORIES = {
  business_hours: { label: "Business hours", mayAutomate: true, approval: "Employee" },
  business_address: { label: "Business address", mayAutomate: true, approval: "Employee" },
  general_product: { label: "General product questions", mayAutomate: true, approval: "Employee" },
  artwork_requirements: { label: "Artwork requirements", mayAutomate: true, approval: "Employee" },
  basic_turnaround: { label: "Basic turnaround questions", mayAutomate: true, approval: "Employee" },
  custom_pricing: { label: "Custom pricing requests", mayAutomate: false, approval: "Employee" },
  wholesale_quotes: { label: "Large wholesale quotes", mayAutomate: false, approval: "Management" },
  complaints: { label: "Customer complaints", mayAutomate: false, approval: "Employee" },
  refunds: { label: "Refund requests", mayAutomate: false, approval: "Management" },
} as const;
export type ReplyCategory = keyof typeof REPLY_CATEGORIES;
const replyCategory = z.enum(Object.keys(REPLY_CATEGORIES) as [ReplyCategory, ...ReplyCategory[]]);

const percent = z.coerce.number().finite().min(0).max(95);

export const SETTINGS_SCHEMAS = {
  general: z.object({
    businessName: z.string().trim().min(1).max(100),
    timezone: z.string().trim().min(1).max(64).refine(isTimeZone, "Choose a valid time zone."),
  }),
  ai: z.object({
    instructions: z.string().max(10_000),
    messengerWaitSeconds: z.coerce.number().int().min(30).max(60),
    flagForReviewAboveQuantity: z.coerce.number().int().min(1).max(100_000),
  }),
  margins: z.object({
    /**
     * Optional extra floor on top of the Price Sheet. null (the default, per the owner on 2026-12-13)
     * means the Price Sheet's markup and tiers are the floor.
     */
    minimumMarginPercent: percent.nullable(),
    categoryMinimums: z.record(productCategory, percent).default({}),
  }),
  quoteReplies: z.object({
    signature: z.string().trim().min(1).max(1000),
    closingSentence: z.string().trim().max(300),
    turnaroundSentence: z.string().trim().max(300),
    /** null = drafts say "plus tax" instead of a total with tax. Defaults to 10.5. */
    salesTaxPercent: z.coerce.number().finite().min(0).max(25).nullable(),
  }),
  automation: z.object({
    emailEnabled: z.boolean(),
    mailbox: z.string().trim().email().max(320),
    messengerEnabled: z.boolean(),
    /** Most customer messages the AI may read in 24 hours, so a flood of spam can't run up costs. */
    dailyAiLimit: z.coerce.number().int().min(1).max(5000),
  }),
  autoReplies: z.object({
    enabled: z.record(replyCategory, z.boolean()).default({}),
  }).superRefine((value, ctx) => {
    for (const [key, on] of Object.entries(value.enabled)) {
      if (on && !REPLY_CATEGORIES[key as ReplyCategory].mayAutomate) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `${REPLY_CATEGORIES[key as ReplyCategory].label} always need approval.` });
      }
    }
  }),
} as const;

export type SettingsKey = keyof typeof SETTINGS_SCHEMAS;
export type Settings<K extends SettingsKey> = z.infer<(typeof SETTINGS_SCHEMAS)[K]>;

export const SETTINGS_DEFAULTS: { [K in SettingsKey]: Settings<K> } = {
  general: { businessName: "318 Laser & Apparel", timezone: "America/Chicago" },
  ai: { instructions: "", messengerWaitSeconds: 45, flagForReviewAboveQuantity: 500 },
  margins: { minimumMarginPercent: null, categoryMinimums: {} },
  quoteReplies: {
    signature: "318laserco.com\n(318) 588-6549\n204 N Main St\nSpringhill LA, 71075",
    closingSentence: "If that works for you, we'll get started on the artwork!",
    turnaroundSentence: "Our turnaround time is 7 to 10 business days!",
    // 10.5%, chosen by the owner on 2026-12-13 (matches the Dec 8 hoodie quote). Editable under Quote replies.
    salesTaxPercent: 10.5,
  },
  automation: { emailEnabled: false, mailbox: "318laser@318laserco.com", messengerEnabled: false, dailyAiLimit: 150 },
  autoReplies: { enabled: {} },
};

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export async function getSettings<K extends SettingsKey>(env: Env, key: K): Promise<Settings<K>> {
  const row = await env.DB.prepare("SELECT value_json FROM settings WHERE key = ?").bind(key).first<{ value_json: string }>();
  if (!row) return SETTINGS_DEFAULTS[key];
  const parsed = SETTINGS_SCHEMAS[key].safeParse({ ...SETTINGS_DEFAULTS[key], ...JSON.parse(row.value_json) });
  // A stored value that no longer validates falls back to the safe default rather than being trusted.
  return (parsed.success ? parsed.data : SETTINGS_DEFAULTS[key]) as Settings<K>;
}

export class SettingsError extends Error {}

export async function saveSettings<K extends SettingsKey>(env: Env, actor: Actor, key: K, input: unknown): Promise<Settings<K>> {
  const parsed = SETTINGS_SCHEMAS[key].safeParse(input);
  if (!parsed.success) throw new SettingsError(parsed.error.issues.map((issue) => issue.message).join(" "));
  const before = await getSettings(env, key);
  const value = parsed.data as Settings<K>;
  await env.DB.prepare(
    "INSERT INTO settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
  ).bind(key, JSON.stringify(value), Date.now(), actor.userId).run();
  await audit(env, actor, "settings.update", "settings", key, { before, after: value });
  return value;
}
