export interface Env {
  DB: D1Database;
  /**
   * The Price Sheet's own D1 database (318-pricing), read-only here: markup %, quantity tiers and
   * second-location rules are read from it so they are never duplicated in this app.
   */
  PRICING_DB?: D1Database;
  /** Cloudflare Workers AI: reads customer messages into quote requests (free daily allowance). */
  AI?: Ai;
  APP_ENV?: string;
  /**
   * "access" (default): Cloudflare Access controls who can open the app; anyone it lets through is an owner.
   * "password": the app's own employee accounts and roles.
   */
  AUTH_MODE?: string;
  /** Cloudflare Access team domain, for example 318laser.cloudflareaccess.com. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Application Audience (AUD) tag of the Access application protecting this Worker. */
  ACCESS_AUD?: string;
  /** Email of the first owner. Used only while the users table is empty. */
  INITIAL_OWNER_EMAIL?: string;
  /** Password of the first owner. Used only while the users table is empty; rotate after first sign-in. */
  INITIAL_OWNER_PASSWORD?: string;
  /** 32 random bytes, base64. Encrypts stored API keys and tokens. */
  SECRETS_MASTER_KEY?: string;
}
