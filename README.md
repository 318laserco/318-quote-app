# 318 Quote Desk

AI-assisted email and Messenger quoting for 318 Laser & Apparel. One Cloudflare Worker with a D1
database, in the same 318 Cloudflare account as the Price Sheet and financial dashboard, opened from
the hub dashboard's "add link" button.

Design doc: https://claude.ai/artifact/FcDRJftLf3rUeqz7Lm2DMN

## Status

**Phase 0 (foundations) is built and tested locally. Nothing is deployed.**

- Employee sign-in with owner, manager and staff roles (PBKDF2 passwords, hashed session tokens,
  12-hour sessions, sign-in rate limiting, forced password change on first sign-in).
- Encrypted storage for supplier API keys (AES-256-GCM, write-only in the dashboard).
- Append-only audit log (enforced by database triggers) and an error log with "mark resolved".
- Settings screens: team, suppliers, profit margins, AI instructions, automatic replies (all off;
  pricing, wholesale, complaint and refund replies can never be automatic), business details.
- 31 automated tests against a real local D1 database.

Phase 1 adds the Microsoft 365 inbox connection (drafts only), the quote engine built on the Price
Sheet's existing pricing, and live S&S stock checks.

## Commands

```
npm ci                    # install
npm test                  # run the test suite (local D1, no network)
npm run typecheck         # TypeScript
npm run dev               # local server at http://localhost:8787 (needs .dev.vars, see .dev.vars.example)
npm run db:migrate:local  # apply migrations to the local dev database
npm run cf:build          # bundle without deploying
```

## First deployment (only when the owner approves it)

1. Confirm the account: `npm run cf:whoami` must list only the 318 account.
2. `npm run cf -- d1 create 318-quote-app`, then put the returned id in `wrangler.jsonc`.
3. `npm run cf -- d1 migrations apply 318-quote-app --remote`.
4. Set the Worker secrets: `SECRETS_MASTER_KEY` (32 random bytes, base64), `INITIAL_OWNER_EMAIL`,
   `INITIAL_OWNER_PASSWORD`, each with `npm run cf -- secret put NAME`.
5. `npm run cf -- deploy`, sign in as the owner, change the password, then delete the two
   `INITIAL_OWNER_*` secrets.
6. Add the workers.dev URL to the hub dashboard with its "add link" button.
