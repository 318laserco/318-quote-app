import type { Env } from "../env";
import { base64ToBytes } from "./encoding";

/**
 * Cloudflare Access sign-in. Access sits in front of the Worker and only lets listed emails through
 * (one-time email code). The Worker still verifies Access's signed token on every request, so a request
 * that reaches workers.dev without passing Access is refused.
 */

type Jwk = JsonWebKey & { kid?: string };
type JwtHeader = { alg?: string; kid?: string };
type JwtPayload = { aud?: string | string[]; email?: string; exp?: number; nbf?: number; iss?: string };

const CERTS_TTL_MS = 60 * 60 * 1000;
let cachedCerts: { team: string; keys: Jwk[]; at: number } | null = null;
let certsFetcher: (url: string) => Promise<Response> = (url) => fetch(url);

/** Test hook: replace how signing keys are fetched. */
export function setCertsFetcherForTests(fetcher: (url: string) => Promise<Response>) {
  certsFetcher = fetcher;
  cachedCerts = null;
}

export function accessConfigured(env: Env): boolean {
  return Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
}

function teamOrigin(env: Env): string {
  const domain = env.ACCESS_TEAM_DOMAIN!.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${domain}`;
}

function decodePart<T>(part: string): T {
  const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  return JSON.parse(new TextDecoder().decode(base64ToBytes(padded))) as T;
}

function base64UrlToBytes(part: string): Uint8Array {
  return base64ToBytes(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
}

async function signingKeys(env: Env, refresh = false): Promise<Jwk[]> {
  const team = teamOrigin(env);
  if (!refresh && cachedCerts && cachedCerts.team === team && Date.now() - cachedCerts.at < CERTS_TTL_MS) return cachedCerts.keys;
  const response = await certsFetcher(`${team}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`Cloudflare Access certificates returned ${response.status}`);
  const body = (await response.json()) as { keys?: Jwk[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  cachedCerts = { team, keys, at: Date.now() };
  return keys;
}

/** Returns the signed-in email, or null if the token is missing, forged, expired or for another app. */
export async function verifyAccessToken(env: Env, token: string | null | undefined): Promise<string | null> {
  if (!token || !accessConfigured(env)) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  let header: JwtHeader, payload: JwtPayload;
  try {
    header = decodePart<JwtHeader>(headerPart);
    payload = decodePart<JwtPayload>(payloadPart);
  } catch {
    return null;
  }
  if (header.alg !== "RS256" || !header.kid) return null;

  let jwk = (await signingKeys(env)).find((key) => key.kid === header.kid);
  if (!jwk) jwk = (await signingKeys(env, true)).find((key) => key.kid === header.kid); // keys rotate
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64UrlToBytes(signaturePart), new TextEncoder().encode(`${headerPart}.${payloadPart}`));
  if (!valid) return null;

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(env.ACCESS_AUD!.trim())) return null;
  if (payload.iss !== teamOrigin(env)) return null;
  if (typeof payload.exp !== "number" || payload.exp < now - 30) return null;
  if (typeof payload.nbf === "number" && payload.nbf > now + 30) return null;
  if (typeof payload.email !== "string" || !payload.email.includes("@")) return null;
  return payload.email.trim().toLowerCase();
}
