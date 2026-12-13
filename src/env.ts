export interface Env {
  DB: D1Database;
  APP_ENV?: string;
  /** Email of the first owner. Used only while the users table is empty. */
  INITIAL_OWNER_EMAIL?: string;
  /** Password of the first owner. Used only while the users table is empty; rotate after first sign-in. */
  INITIAL_OWNER_PASSWORD?: string;
  /** 32 random bytes, base64. Encrypts stored API keys and tokens. */
  SECRETS_MASTER_KEY?: string;
}
