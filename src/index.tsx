import { Hono } from "hono";
import type { AppEnv } from "./app-types";
import type { Env } from "./env";
import { logError } from "./lib/errors";
import { requireSignIn, sameOriginPosts, securityHeaders } from "./middleware";
import { authRoutes } from "./routes/auth";
import { homeRoutes } from "./routes/home";
import { logRoutes } from "./routes/logs";
import { inboxRoutes } from "./routes/inbox";
import { quoteRoutes } from "./routes/quotes";
import { settingsRoutes } from "./routes/settings";
import { supplierRoutes } from "./routes/suppliers";
import { teamRoutes } from "./routes/team";
import { webhookRoutes } from "./routes/webhooks";
import { runAutomation } from "./lib/inbox/auto-draft";
import { CSS } from "./views/style";

export const app = new Hono<AppEnv>();

app.use("*", securityHeaders);
app.use("*", sameOriginPosts);

app.get("/health", (c) => c.json({ ok: true }));
app.get("/app.css", (c) => c.body(CSS, 200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=300" }));

// Called by Meta, not by people: outside sign-in, checked by signature.
app.route("/", webhookRoutes);

app.use("*", requireSignIn);

app.route("/", authRoutes);
app.route("/", homeRoutes);
app.route("/", quoteRoutes);
app.route("/", inboxRoutes);
app.route("/", teamRoutes);
app.route("/", supplierRoutes);
app.route("/", settingsRoutes);
app.route("/", logRoutes);

app.notFound((c) => c.text("Not found.", 404));

app.onError(async (error, c) => {
  await logError(c.env, `${c.req.method} ${c.req.path}`, error);
  return c.text("Something went wrong. It has been recorded in the error log.", 500);
});

export default {
  fetch: app.fetch,
  /** Every minute: read new messages and save quote drafts. Never sends anything. */
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(runAutomation(env).catch((error) => logError(env, "scheduled", error)));
  },
} satisfies ExportedHandler<Env>;
