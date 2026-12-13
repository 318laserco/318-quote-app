import type { NewInbound } from "./messages";

/**
 * Facebook Messenger webhook helpers. Meta signs every POST with the app secret
 * (X-Hub-Signature-256: sha256=<hex HMAC of the raw body>); anything unsigned is dropped.
 */

export const FACEBOOK_GRAPH = "https://graph.facebook.com/v23.0";

function hex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signatureFor(appSecret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `sha256=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody)))}`;
}

export async function verifySignature(appSecret: string, rawBody: string, header: string | undefined): Promise<boolean> {
  if (!header || !appSecret) return false;
  return constantTimeEqual(await signatureFor(appSecret, rawBody), header.trim().toLowerCase());
}

type MessagingEvent = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; attachments?: { type?: string }[] };
};
type WebhookBody = { object?: string; entry?: { id?: string; messaging?: MessagingEvent[] }[] };

/** Customer messages from a webhook body. Echoes of the page's own replies, reads and deliveries are left out. */
export function messengerMessages(body: unknown): NewInbound[] {
  const data = body as WebhookBody;
  if (!data || data.object !== "page" || !Array.isArray(data.entry)) return [];
  const out: NewInbound[] = [];
  for (const entry of data.entry.slice(0, 50)) {
    for (const event of (entry.messaging ?? []).slice(0, 100)) {
      const message = event.message;
      const psid = event.sender?.id;
      if (!message || message.is_echo || !message.mid || !psid || psid === entry.id) continue;
      const attachments = (message.attachments ?? []).map((a) => a.type ?? "file");
      const text = [message.text ?? "", ...attachments.map((type) => `[${type === "image" ? "photo" : type} attached]`)].filter(Boolean).join("\n");
      if (!text) continue;
      out.push({
        channel: "messenger",
        externalId: message.mid,
        threadKey: psid,
        senderName: "",
        senderAddress: psid,
        subject: "",
        body: text,
        link: "https://business.facebook.com/latest/inbox/all",
        receivedAt: typeof event.timestamp === "number" && event.timestamp > 0 ? event.timestamp : Date.now(),
        status: "pending",
        note: "",
      });
    }
  }
  return out;
}

/** Looks up a customer's name for the greeting. Optional: without a page token the reply says "Hello". */
export async function messengerName(pageToken: string | null, psid: string): Promise<string> {
  if (!pageToken || !/^\d{1,30}$/.test(psid)) return "";
  try {
    const response = await fetch(`${FACEBOOK_GRAPH}/${psid}?fields=first_name,last_name`, { headers: { authorization: `Bearer ${pageToken}` } });
    if (!response.ok) return "";
    const data = (await response.json()) as { first_name?: string; last_name?: string };
    return [data.first_name, data.last_name].filter((part) => typeof part === "string" && part.length < 60).join(" ").trim();
  } catch {
    return "";
  }
}
