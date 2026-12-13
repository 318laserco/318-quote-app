import { Hono } from "hono";
import type { AppEnv } from "../app-types";
import { logError } from "../lib/errors";
import { saveInbound } from "../lib/inbox/messages";
import { messengerMessages, verifySignature } from "../lib/inbox/messenger";
import { getSecret } from "../lib/secrets";
import { getSettings } from "../lib/settings";

/**
 * Public endpoints called by Meta. They sit outside sign-in (Cloudflare Access must bypass /webhooks/*),
 * so every POST must carry a valid signature made with the app secret. They only store messages;
 * drafting happens later in the scheduled run.
 */
export const webhookRoutes = new Hono<AppEnv>();

const MAX_BODY_BYTES = 512 * 1024;

webhookRoutes.get("/webhooks/messenger", async (c) => {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token") ?? "";
  const challenge = c.req.query("hub.challenge") ?? "";
  const expected = await getSecret(c.env, "META_VERIFY_TOKEN").catch(() => null);
  if (mode !== "subscribe" || !expected || token !== expected || !/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) return c.text("Forbidden", 403);
  return c.text(challenge, 200);
});

webhookRoutes.post("/webhooks/messenger", async (c) => {
  const length = Number(c.req.header("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return c.text("Too large", 413);
  const raw = await c.req.text();
  if (raw.length > MAX_BODY_BYTES) return c.text("Too large", 413);
  const secret = await getSecret(c.env, "META_APP_SECRET").catch(() => null);
  if (!secret) return c.text("Not configured", 503);
  if (!(await verifySignature(secret, raw, c.req.header("x-hub-signature-256")))) return c.text("Bad signature", 401);
  // Meta retries anything that isn't a 200, so from here on always answer 200.
  try {
    if (!(await getSettings(c.env, "automation")).messengerEnabled) return c.text("OK", 200);
    for (const message of messengerMessages(JSON.parse(raw))) await saveInbound(c.env, message);
  } catch (error) {
    await logError(c.env, "webhook.messenger", error);
  }
  return c.text("OK", 200);
});
