import { Hono } from "hono";
import type { AppContext, AppEnv } from "../app-types";
import { formText, noticeFrom, redirectWithNotice } from "../app-types";
import { actorFor } from "../lib/auth";
import { can, type Permission } from "../lib/permissions";
import { getSettings, PRODUCT_CATEGORIES, REPLY_CATEGORIES, saveSettings, SettingsError, type ProductCategory, type ReplyCategory, type SettingsKey } from "../lib/settings";
import { getState, setState } from "../lib/inbox/sync-state";
import { requirePermission } from "../middleware";
import { Notice, Page } from "../views/layout";

export const settingsRoutes = new Hono<AppEnv>();

/** Shared POST handling: permission check, validation error shown in place, audit via saveSettings. */
function savable<K extends SettingsKey>(
  path: string,
  key: K,
  edit: Permission,
  toInput: (form: Record<string, string>) => unknown,
  render: (c: AppContext, error?: string) => Promise<Response>,
) {
  settingsRoutes.post(path, requirePermission(edit), async (c) => {
    const form = await formText(c);
    try {
      await saveSettings(c.env, actorFor(c.get("user")), key, toInput(form));
    } catch (error) {
      if (error instanceof SettingsError) return render(c, error.message);
      throw error;
    }
    return redirectWithNotice(c, path, "saved");
  });
}

const disabledUnless = (c: AppContext, permission: Permission) => !can(c.get("user").role, permission);

/* ---------- Profit margins (owner edits) ---------- */

async function marginsPage(c: AppContext, error?: string) {
  const s = await getSettings(c.env, "margins");
  const locked = disabledUnless(c, "margins.manage");
  return c.html(
    <Page title="Profit margins" user={c.get("user")} path="/settings/margins">
      <h1>Profit margins</h1>
      <p class="lead">Quote prices come from the Price Sheet's markup and quantity tiers, which are the floor. Set a minimum here only if you want an extra check: any size priced under it is left unpriced and sent to manual review.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      {locked && <Notice kind="warn" text="Only an owner can change margins." />}
      <form method="post" action="/settings/margins" class="card">
        <fieldset disabled={locked} style="border:0;padding:0;margin:0">
          <label for="minimumMarginPercent">Minimum gross margin, all products <span class="hint">percent of the selling price; leave blank if not decided yet</span></label>
          <input id="minimumMarginPercent" name="minimumMarginPercent" type="number" min="0" max="95" step="0.1" value={s.minimumMarginPercent ?? ""} />
          <h3>Product line minimums <span class="hint">optional; blank uses the overall minimum</span></h3>
          {(Object.keys(PRODUCT_CATEGORIES) as ProductCategory[]).map((key) => (
            <>
              <label for={`cat_${key}`}>{PRODUCT_CATEGORIES[key]}</label>
              <input id={`cat_${key}`} name={`cat_${key}`} type="number" min="0" max="95" step="0.1" value={s.categoryMinimums[key] ?? ""} />
            </>
          ))}
          <button>Save margins</button>
        </fieldset>
      </form>
    </Page>,
    error ? 400 : 200,
  );
}

settingsRoutes.get("/settings/margins", requirePermission("settings.view"), (c) => marginsPage(c));
savable("/settings/margins", "margins", "margins.manage", (f) => {
  const categoryMinimums: Record<string, string> = {};
  for (const key of Object.keys(PRODUCT_CATEGORIES)) {
    const value = f[`cat_${key}`]?.trim();
    if (value) categoryMinimums[key] = value;
  }
  const overall = f.minimumMarginPercent?.trim();
  return { minimumMarginPercent: overall ? overall : null, categoryMinimums };
}, marginsPage);

/* ---------- Quote replies (owner edits; tax affects totals) ---------- */

async function quoteRepliesPage(c: AppContext, error?: string) {
  const s = await getSettings(c.env, "quoteReplies");
  const locked = disabledUnless(c, "margins.manage");
  return c.html(
    <Page title="Quote replies" user={c.get("user")} path="/settings/quote-replies">
      <h1>Quote replies</h1>
      <p class="lead">Fixed wording added to every quote draft. Prices always come from the Price Sheet.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      {locked && <Notice kind="warn" text="Only an owner can change these." />}
      <form method="post" action="/settings/quote-replies" class="card">
        <fieldset disabled={locked} style="border:0;padding:0;margin:0">
          <label for="signature">Signature <span class="hint">goes under "Thanks,"</span></label>
          <textarea id="signature" name="signature" maxlength={1000} style="min-height:110px">{s.signature}</textarea>
          <label for="closingSentence">Closing sentence <span class="hint">after the prices; blank to leave out</span></label>
          <input id="closingSentence" name="closingSentence" type="text" maxlength={300} value={s.closingSentence} />
          <label for="turnaroundSentence">Turnaround sentence <span class="hint">added when the customer asks how long it takes</span></label>
          <input id="turnaroundSentence" name="turnaroundSentence" type="text" maxlength={300} value={s.turnaroundSentence} />
          <label for="salesTaxPercent">Sales tax, percent <span class="hint">blank: drafts say "plus tax"; set: drafts give a total with tax</span></label>
          <input id="salesTaxPercent" name="salesTaxPercent" type="number" min="0" max="25" step="0.001" value={s.salesTaxPercent ?? ""} />
          <button>Save quote replies</button>
        </fieldset>
      </form>
    </Page>,
    error ? 400 : 200,
  );
}

settingsRoutes.get("/settings/quote-replies", requirePermission("settings.view"), (c) => quoteRepliesPage(c));
savable("/settings/quote-replies", "quoteReplies", "margins.manage", (f) => ({
  signature: (f.signature ?? "").replace(/\r\n/g, "\n"),
  closingSentence: f.closingSentence ?? "",
  turnaroundSentence: f.turnaroundSentence ?? "",
  salesTaxPercent: f.salesTaxPercent?.trim() ? f.salesTaxPercent.trim() : null,
}), quoteRepliesPage);

/* ---------- Automatic drafting (owner) ---------- */

async function automationPage(c: AppContext, error?: string) {
  const s = await getSettings(c.env, "automation");
  const locked = disabledUnless(c, "autoreply.manage");
  const webhook = `${new URL(c.req.url).origin}/webhooks/messenger`;
  return c.html(
    <Page title="Automatic drafting" user={c.get("user")} path="/settings/automation">
      <h1>Automatic drafting</h1>
      <p class="lead">When it's on, new customer emails, Google Voice texts (forwarded by email) and Messenger messages are read every minute and turned into quote drafts. Nothing is ever sent: every draft waits in Quote drafts for someone to approve it.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      {locked && <Notice kind="warn" text="Only an owner can change these." />}
      <form method="post" action="/settings/automation" class="card">
        <fieldset disabled={locked} style="border:0;padding:0;margin:0">
          <label><input type="checkbox" name="emailEnabled" checked={s.emailEnabled} /> Draft quotes from new emails and Google Voice texts</label>
          <label for="mailbox">Mailbox to read <span class="hint">only mail that arrives after you turn this on is read</span></label>
          <input id="mailbox" name="mailbox" type="email" maxlength={320} value={s.mailbox} />
          <label><input type="checkbox" name="messengerEnabled" checked={s.messengerEnabled} /> Draft quotes from Facebook Messenger</label>
          <label for="dailyAiLimit">Most messages the AI may read in 24 hours <span class="hint">a safety limit on cost if a flood of spam arrives</span></label>
          <input id="dailyAiLimit" name="dailyAiLimit" type="number" min="1" max="5000" step="1" value={s.dailyAiLimit} />
          <button>Save automatic drafting</button>
        </fieldset>
      </form>
      <div class="card">
        <h2>Messenger webhook</h2>
        <p class="hint">In the Meta app's Messenger settings, use this callback URL and the same verify token you saved under Suppliers and API keys.</p>
        <pre>{webhook}</pre>
      </div>
    </Page>,
    error ? 400 : 200,
  );
}

settingsRoutes.get("/settings/automation", requirePermission("settings.view"), (c) => automationPage(c));
settingsRoutes.post("/settings/automation", requirePermission("autoreply.manage"), async (c) => {
  const f = await formText(c);
  let saved;
  try {
    saved = await saveSettings(c.env, actorFor(c.get("user")), "automation", {
      emailEnabled: f.emailEnabled === "on",
      mailbox: (f.mailbox ?? "").trim(),
      messengerEnabled: f.messengerEnabled === "on",
      dailyAiLimit: f.dailyAiLimit ?? "",
    });
  } catch (error) {
    if (error instanceof SettingsError) return automationPage(c, error.message);
    throw error;
  }
  // Reading starts from the moment email drafting is turned on; older mail is left alone.
  if (saved.emailEnabled && !(await getState(c.env, "email.since"))) await setState(c.env, "email.since", String(Date.now()));
  return redirectWithNotice(c, "/settings/automation", "saved");
});

/* ---------- AI instructions (owner or manager) ---------- */

async function aiPage(c: AppContext, error?: string) {
  const s = await getSettings(c.env, "ai");
  return c.html(
    <Page title="AI instructions" user={c.get("user")} path="/settings/ai">
      <h1>AI instructions</h1>
      <p class="lead">Extra guidance for how replies are written. These can't override the built-in rules: no invented prices, no unverified stock, nothing sent without approval.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      <form method="post" action="/settings/ai" class="card">
        <label for="instructions">Writing instructions <span class="hint">tone, phrases to use or avoid, how to sign off</span></label>
        <textarea id="instructions" name="instructions" maxlength={10000}>{s.instructions}</textarea>
        <label for="messengerWaitSeconds">Messenger wait time, seconds <span class="hint">how long to wait after a customer's last message before drafting (30 to 60)</span></label>
        <input id="messengerWaitSeconds" name="messengerWaitSeconds" type="number" min="30" max="60" value={s.messengerWaitSeconds} />
        <label for="flagForReviewAboveQuantity">Send to management review above this many pieces</label>
        <input id="flagForReviewAboveQuantity" name="flagForReviewAboveQuantity" type="number" min="1" max="100000" value={s.flagForReviewAboveQuantity} />
        <button>Save AI settings</button>
      </form>
    </Page>,
    error ? 400 : 200,
  );
}

settingsRoutes.get("/settings/ai", requirePermission("ai.manage"), (c) => aiPage(c));
savable("/settings/ai", "ai", "ai.manage", (f) => ({ instructions: f.instructions ?? "", messengerWaitSeconds: f.messengerWaitSeconds, flagForReviewAboveQuantity: f.flagForReviewAboveQuantity }), aiPage);

/* ---------- Automatic replies (owner edits; all off by default) ---------- */

async function autoRepliesPage(c: AppContext, error?: string) {
  const s = await getSettings(c.env, "autoReplies");
  const locked = disabledUnless(c, "autoreply.manage");
  return c.html(
    <Page title="Automatic replies" user={c.get("user")} path="/settings/auto-replies">
      <h1>Automatic replies</h1>
      <p class="lead">Every reply currently needs an employee to approve it. These switches are stored for later; no reply is sent automatically until automatic sending is built, tested and turned on.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      {locked && <Notice kind="warn" text="Only an owner can change these." />}
      <form method="post" action="/settings/auto-replies" class="card">
        <fieldset disabled={locked} style="border:0;padding:0;margin:0">
          <table>
            <thead><tr><th>Message type</th><th>Automatic</th><th>Otherwise approved by</th></tr></thead>
            <tbody>
              {(Object.keys(REPLY_CATEGORIES) as ReplyCategory[]).map((key) => {
                const cat = REPLY_CATEGORIES[key];
                return (
                  <tr>
                    <td><label for={`auto_${key}`} style="margin:0;font-weight:400">{cat.label}</label></td>
                    <td>{cat.mayAutomate ? <input id={`auto_${key}`} type="checkbox" name={`auto_${key}`} value="1" checked={Boolean(s.enabled[key])} /> : <span class="pill">Always needs approval</span>}</td>
                    <td>{cat.approval}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <label><input type="checkbox" name="confirm" value="1" /> I understand that switching a type on lets the app answer those messages without review, once automatic sending exists.</label>
          <button>Save</button>
        </fieldset>
      </form>
    </Page>,
    error ? 400 : 200,
  );
}

settingsRoutes.get("/settings/auto-replies", requirePermission("settings.view"), (c) => autoRepliesPage(c));
settingsRoutes.post("/settings/auto-replies", requirePermission("autoreply.manage"), async (c) => {
  const f = await formText(c);
  const enabled: Record<string, boolean> = {};
  for (const key of Object.keys(REPLY_CATEGORIES)) enabled[key] = f[`auto_${key}`] === "1";
  const before = await getSettings(c.env, "autoReplies");
  const turningOn = Object.entries(enabled).some(([key, on]) => on && !before.enabled[key as ReplyCategory]);
  if (turningOn && f.confirm !== "1") return autoRepliesPage(c, "Tick the confirmation box to switch on automatic replies.");
  try {
    await saveSettings(c.env, actorFor(c.get("user")), "autoReplies", { enabled });
  } catch (error) {
    if (error instanceof SettingsError) return autoRepliesPage(c, error.message);
    throw error;
  }
  return redirectWithNotice(c, "/settings/auto-replies", "saved");
});

/* ---------- Business details ---------- */

async function generalPage(c: AppContext, error?: string) {
  const s = await getSettings(c.env, "general");
  const locked = disabledUnless(c, "margins.manage");
  return c.html(
    <Page title="Business details" user={c.get("user")} path="/settings/general">
      <h1>Business details</h1>
      <p class="lead">Policies, hours and FAQs move into the knowledge base in Phase 2.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      <form method="post" action="/settings/general" class="card">
        <fieldset disabled={locked} style="border:0;padding:0;margin:0">
          <label for="businessName">Business name</label>
          <input id="businessName" name="businessName" type="text" maxlength={100} value={s.businessName} />
          <label for="timezone">Time zone <span class="hint">IANA name, for example America/Chicago</span></label>
          <input id="timezone" name="timezone" type="text" value={s.timezone} />
          <button>Save</button>
        </fieldset>
      </form>
    </Page>,
    error ? 400 : 200,
  );
}

settingsRoutes.get("/settings/general", requirePermission("settings.view"), (c) => generalPage(c));
savable("/settings/general", "general", "margins.manage", (f) => ({ businessName: f.businessName ?? "", timezone: f.timezone ?? "" }), generalPage);
