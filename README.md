# 318 Quote Desk

AI-assisted email and Messenger quoting for 318 Laser & Apparel. One Cloudflare Worker with a D1
database, in the same 318 Cloudflare account as the Price Sheet and financial dashboard, opened from
the hub dashboard's "add link" button.

Design doc: https://claude.ai/artifact/FcDRJftLf3rUeqz7Lm2DMN

## Status

**Phase 0 (foundations) is built and tested locally. Nothing is deployed.**

- Sign-in through Cloudflare Access (default, `AUTH_MODE = "access"`): only emails listed in the Access
  policy get in, with a one-time email code. The Worker verifies Access's signed token on every request
  and refuses everyone if Access isn't configured. Everyone let in is an owner for now.
- The app's own employee accounts (owner, manager, staff) are kept behind `AUTH_MODE = "password"`
  (PBKDF2 passwords, hashed session tokens, rate limiting, forced password change).
- Encrypted storage for supplier API keys (AES-256-GCM, write-only in the dashboard).
- Append-only audit log (enforced by database triggers) and an error log with "mark resolved".
- Settings screens: team, suppliers, profit margins, AI instructions, automatic replies (all off;
  pricing, wholesale, complaint and refund replies can never be automatic), business details.
- Automated tests against a real local D1 database (61 with Phase 1 quoting).

**Phase 1 (in progress): quote drafting.** Under *Quote drafts*, an employee pastes a customer email,
lets the AI (free Cloudflare Workers AI by default; Claude only if a key is saved) read it into items (or types them), checks them, and prices it. The engine
(`src/lib/quotes/engine.ts`) reads the markup %, quantity tiers and second-location rule live from the
Price Sheet's D1 database (`PRICING_DB`, read-only), takes each size's cost and stock from S&S, and
rounds up to the next $0.50 like the Price Sheet's Customer View. All garments in an order combine for
the tier; hats combine separately; options to compare are priced at their own quantity. Anything it
can't price is flagged and left out of the prices. The reply draft (`src/lib/quotes/draft.ts`) follows
318's own quote emails and waits for an employee to approve it; nothing is sent from the app yet.
Still to come in Phase 1: the Microsoft 365 inbox connection (drafts only).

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
4. Set the Worker secret `SECRETS_MASTER_KEY` (32 random bytes, base64) with `npm run cf -- secret put SECRETS_MASTER_KEY`.
5. `npm run cf -- deploy`. Until step 6 is done the app answers 503 to everyone.
6. In Cloudflare Zero Trust, add a self-hosted Access application for the workers.dev hostname with an
   Allow policy listing the owners' emails (login method: one-time PIN). Put the team domain and the
   application's AUD tag in `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` in `wrangler.jsonc`, then deploy again.
7. Add the workers.dev URL to the hub dashboard with its "add link" button.

## Automatic drafting (Phase 2)

Every minute a cron run reads new customer messages and saves quote drafts. Nothing is sent; every draft waits for approval.

- **Email:** Microsoft Graph delta on the inbox of the mailbox in Settings > Automatic drafting. Needs an Entra app
  registration (Mail.Read application permission granted only through Exchange RBAC for Applications, scoped to that
  mailbox) with its tenant ID, client ID and secret saved under Suppliers and API keys.
- **Google Voice texts:** turn on Voice > Settings > Messages > Forward messages to email, then forward those emails
  (from `txt.voice.google.com`) to the business mailbox with a Gmail filter. They are drafted as text replies.
- **Messenger:** Meta webhook at `/webhooks/messenger` (signed with the app secret; Cloudflare Access must bypass
  `/webhooks/*`). Messages are drafted once the customer has been quiet for the wait set under AI instructions.
- Incoming messages lists everything seen, with retry and "write a quote by hand".
- A daily AI read limit caps cost.
