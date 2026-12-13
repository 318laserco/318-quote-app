import type { Context } from "hono";
import type { Env } from "./env";
import type { CurrentUser } from "./lib/auth";

export type AppEnv = { Bindings: Env; Variables: { user: CurrentUser; timeZone: string } };
export type AppContext = Context<AppEnv>;

/** Fixed confirmation messages, chosen by key so nothing from the URL is echoed into the page. */
const NOTICES = {
  saved: "Saved.",
  added: "Team member added. Give them their temporary password in person or by phone; they'll choose a new one at first sign-in.",
  reset: "Password reset. They'll choose a new one at next sign-in.",
  updated: "Updated.",
  removed: "Removed.",
  resolved: "Marked as resolved.",
  password: "Your password has been changed.",
} as const;

export function noticeFrom(c: AppContext): string | null {
  const key = c.req.query("notice");
  return key && key in NOTICES ? NOTICES[key as keyof typeof NOTICES] : null;
}

export function redirectWithNotice(c: AppContext, path: string, notice: keyof typeof NOTICES) {
  return c.redirect(`${path}?notice=${notice}`, 303);
}

export async function formText(c: AppContext): Promise<Record<string, string>> {
  const body = await c.req.parseBody();
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(body)) if (typeof value === "string") out[key] = value;
  return out;
}
