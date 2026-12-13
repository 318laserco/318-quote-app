import { bytesToBase64Url, randomToken, timingSafeEqual } from "./encoding";

// Same scheme as the Price Sheet app (PBKDF2-SHA256, 100,000 iterations, unique salt).
const ITERATIONS = 100_000;
export const MIN_PASSWORD_LENGTH = 12;

export async function hashPassword(password: string, salt = randomToken(16)): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: ITERATIONS },
    key,
    256,
  );
  return `pbkdf2_sha256$${ITERATIONS}$${salt}$${bytesToBase64Url(new Uint8Array(bits))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, iterations, salt, expected] = stored.split("$");
  if (algorithm !== "pbkdf2_sha256" || iterations !== String(ITERATIONS) || !salt || !expected) return false;
  return timingSafeEqual(await hashPassword(password, salt), stored);
}

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Passwords must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 200) return "Passwords must be 200 characters or fewer.";
  return null;
}
