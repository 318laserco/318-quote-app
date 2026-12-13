import { createMiddleware } from "hono/factory";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "./app-types";
import { SESSION_COOKIE, userForSession } from "./lib/auth";
import { can, type Permission } from "./lib/permissions";
import { getSettings } from "./lib/settings";

export const securityHeaders = createMiddleware<AppEnv>(async (c, next) => {
  await next();
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin");
  c.header("Strict-Transport-Security", "max-age=31536000");
  c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (!c.res.headers.has("Cache-Control")) c.header("Cache-Control", "no-store");
});

/** Rejects cross-site form posts. Browsers always send Origin or Sec-Fetch-Site on POST. */
export const sameOriginPosts = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    const expected = new URL(c.req.url).origin;
    const ok = origin ? origin === expected : site === "same-origin";
    if (!ok) return c.text("This request was blocked because it did not come from this app.", 403);
  }
  await next();
});

const PUBLIC_PATHS = new Set(["/login", "/health", "/app.css"]);

export const requireSignIn = createMiddleware<AppEnv>(async (c, next) => {
  if (PUBLIC_PATHS.has(c.req.path)) return next();
  const user = await userForSession(c.env, getCookie(c, SESSION_COOKIE));
  if (!user) return c.req.method === "GET" ? c.redirect("/login", 303) : c.text("Please sign in again.", 401);
  if (user.mustChangePassword && c.req.path !== "/account/password" && c.req.path !== "/logout") return c.redirect("/account/password", 303);
  c.set("user", user);
  c.set("timeZone", (await getSettings(c.env, "general")).timezone);
  await next();
});

export function requirePermission(permission: Permission) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (!can(c.get("user").role, permission)) return c.text("You don't have access to this page.", 403);
    await next();
  });
}
