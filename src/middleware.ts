import { createMiddleware } from "hono/factory";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "./app-types";
import { accessConfigured, verifyAccessToken } from "./lib/access";
import { authMode, SESSION_COOKIE, userForAccessEmail, userForSession, type CurrentUser } from "./lib/auth";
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
  // Webhooks come from other servers, not browsers; they are checked by signature instead.
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && !c.req.path.startsWith("/webhooks/")) {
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
  let user: CurrentUser | null;
  if (authMode(c.env) === "access") {
    // Fail closed: without Access settings nobody gets in.
    if (!accessConfigured(c.env)) return c.text("Sign-in isn't configured yet (Cloudflare Access settings are missing).", 503);
    const email = await verifyAccessToken(c.env, c.req.header("cf-access-jwt-assertion") ?? getCookie(c, "CF_Authorization"));
    if (!email) return c.text("Open this app through its Cloudflare Access link to sign in.", 403);
    user = await userForAccessEmail(c.env, email);
    if (!user) return c.text("Your access to this app has been turned off.", 403);
  } else {
    user = await userForSession(c.env, getCookie(c, SESSION_COOKIE));
    if (!user) return c.req.method === "GET" ? c.redirect("/login", 303) : c.text("Please sign in again.", 401);
  }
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

/** Pages that only exist when the app manages its own passwords. */
export const passwordModeOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (authMode(c.env) !== "password") return c.notFound();
  await next();
});
