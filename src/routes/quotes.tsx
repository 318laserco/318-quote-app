import { Hono } from "hono";
import type { AppContext, AppEnv } from "../app-types";
import { formText, noticeFrom, redirectWithNotice } from "../app-types";
import { audit } from "../lib/audit";
import { actorFor } from "../lib/auth";
import { logError } from "../lib/errors";
import { can } from "../lib/permissions";
import { getSecret } from "../lib/secrets";
import { getSettings } from "../lib/settings";
import { bandLabel, type QuoteItem, type QuoteRequest } from "../lib/quotes/engine";
import { extractQuoteRequest, type ExtractedRequest } from "../lib/quotes/extract";
import { formatSizeBreakdown, parseSizeBreakdown, SizeParseError } from "../lib/quotes/sizes";
import { draftQuote } from "../lib/quotes/service";
import { decideDraft, DraftDecidedError, getDraft, listDrafts, updateDraftText, type DraftStatus } from "../lib/quotes/store";
import { getInbound } from "../lib/inbox/messages";
import { requirePermission } from "../middleware";
import { formatTime, Notice, Page } from "../views/layout";

export const quoteRoutes = new Hono<AppEnv>();
quoteRoutes.use("/quotes", requirePermission("inbox.work"));
quoteRoutes.use("/quotes/*", requirePermission("inbox.work"));

const ITEM_ROWS = 6;
const CHANNEL_LABEL = { manual: "Entered by hand", email: "Email", messenger: "Facebook Messenger", sms: "Text message (Google Voice)" } as const;
const SEND_FROM = { manual: "Outlook or wherever the customer asked", email: "Outlook", messenger: "Messenger", sms: "Google Voice" } as const;
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

type ItemForm = { kind: string; description: string; brand: string; style: string; color: string; locations: string; sizes: string; quantity: string };
type FormState = {
  customerName: string; customerEmail: string; subject: string; message: string;
  mode: string; questions: string; turnaround: boolean; items: ItemForm[]; aiSummary?: string;
};

const blankItem = (): ItemForm => ({ kind: "garment", description: "", brand: "", style: "", color: "", locations: "", sizes: "", quantity: "" });
const blankForm = (): FormState => ({ customerName: "", customerEmail: "", subject: "", message: "", mode: "order", questions: "", turnaround: false, items: Array.from({ length: ITEM_ROWS }, blankItem) });

function readForm(f: Record<string, string>): FormState {
  const items = Array.from({ length: ITEM_ROWS }, (_, i) => ({
    kind: f[`item${i}_kind`] === "hat" ? "hat" : "garment",
    description: (f[`item${i}_description`] ?? "").trim(),
    brand: (f[`item${i}_brand`] ?? "").trim(),
    style: (f[`item${i}_style`] ?? "").trim(),
    color: (f[`item${i}_color`] ?? "").trim(),
    locations: (f[`item${i}_locations`] ?? "").trim(),
    sizes: (f[`item${i}_sizes`] ?? "").trim(),
    quantity: (f[`item${i}_quantity`] ?? "").trim(),
  }));
  return {
    customerName: (f.customerName ?? "").trim().slice(0, 200),
    customerEmail: (f.customerEmail ?? "").trim().slice(0, 320),
    subject: (f.subject ?? "").trim().slice(0, 500),
    message: (f.message ?? "").slice(0, 50_000),
    mode: f.mode === "options" ? "options" : "order",
    questions: (f.questions ?? "").slice(0, 2000),
    turnaround: f.turnaround === "on",
    items,
  };
}

function fromExtracted(base: FormState, x: ExtractedRequest): FormState {
  const items: ItemForm[] = x.items.slice(0, ITEM_ROWS).map((item) => ({
    kind: item.kind,
    description: item.description,
    brand: item.brand,
    style: item.style,
    color: item.color,
    locations: item.locations ? String(item.locations) : "",
    sizes: formatSizeBreakdown(item.sizes.filter((s) => s.qty > 0)),
    quantity: item.sizes.length || !item.quantity ? "" : String(item.quantity),
  }));
  while (items.length < ITEM_ROWS) items.push(blankItem());
  return { ...base, customerName: base.customerName || x.customerName, mode: x.mode, questions: x.questions.join("\n"), turnaround: x.askedAboutTurnaround, items, aiSummary: x.summary };
}

class FormError extends Error {}

function toRequest(form: FormState): QuoteRequest {
  const items: QuoteItem[] = [];
  form.items.forEach((row, i) => {
    const filled = row.description || row.brand || row.style || row.color || row.sizes || row.quantity;
    if (!filled) return;
    let sizes: { size: string; qty: number }[] = [];
    try {
      sizes = row.sizes ? parseSizeBreakdown(row.sizes) : [];
    } catch (error) {
      if (error instanceof SizeParseError) throw new FormError(`Item ${i + 1}: ${error.message}`);
      throw error;
    }
    const quantity = row.quantity ? Number(row.quantity) : null;
    if (quantity !== null && (!Number.isInteger(quantity) || quantity < 1 || quantity > 100_000)) throw new FormError(`Item ${i + 1}: quantity must be a whole number.`);
    const locations = row.locations ? Number(row.locations) : null;
    if (locations !== null && (!Number.isInteger(locations) || locations < 1 || locations > 6)) throw new FormError(`Item ${i + 1}: print locations must be a whole number.`);
    items.push({ kind: row.kind === "hat" ? "hat" : "garment", description: row.description, brand: row.brand, style: row.style, color: row.color, locations, sizes, quantity });
  });
  if (!items.length) throw new FormError("Add at least one item to price.");
  return { mode: form.mode === "options" ? "options" : "order", items };
}

/* ---------- List ---------- */

const STATUS_LABEL: Record<DraftStatus, string> = { needs_review: "Needs review", ready: "Ready to approve", approved: "Approved", rejected: "Rejected" };
const STATUS_PILL: Record<DraftStatus, string> = { needs_review: "warn", ready: "ok", approved: "ok", rejected: "" };

quoteRoutes.get("/quotes", async (c) => {
  const drafts = await listDrafts(c.env);
  const tz = c.get("timeZone");
  return c.html(
    <Page title="Quote drafts" user={c.get("user")} path="/quotes">
      <h1>Quote drafts</h1>
      <p class="lead">Every draft waits for an employee. Nothing here is sent to a customer.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <p><a href="/quotes/new">Start a quote from a customer email</a></p>
      {drafts.length === 0 ? <p class="hint">No quote drafts yet.</p> : (
        <table>
          <thead><tr><th>Created</th><th>Customer</th><th>Subject</th><th>Status</th></tr></thead>
          <tbody>
            {drafts.map((d) => (
              <tr>
                <td>{formatTime(d.createdAt, tz)}</td>
                <td><a href={`/quotes/${d.id}`}>{d.customerName || d.customerEmail || `Quote ${d.id}`}</a></td>
                <td>{d.subject}</td>
                <td><span class={`pill ${STATUS_PILL[d.status]}`}>{STATUS_LABEL[d.status]}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>,
  );
});

/* ---------- New quote ---------- */

async function newQuotePage(c: AppContext, form: FormState, error?: string, status = 200) {
  const aiReady = Boolean(c.env.SECRETS_MASTER_KEY) && (await getSecret(c.env, "ANTHROPIC_API_KEY").catch(() => null)) !== null;
  return c.html(
    <Page title="New quote" user={c.get("user")} path="/quotes">
      <h1>New quote</h1>
      <p class="lead">Paste the customer's email, let the AI fill in the items (or type them), check them, then price. Prices come only from the Price Sheet and live S&amp;S costs.</p>
      <Notice kind="error" text={error} />
      {form.aiSummary && <Notice kind="ok" text={`AI reading: ${form.aiSummary} Check every field before pricing.`} />}
      <form method="post" action="/quotes/new">
        <div class="card">
          <h2>Customer email</h2>
          <label for="customerName">Customer name</label>
          <input id="customerName" name="customerName" type="text" maxlength={200} value={form.customerName} />
          <label for="customerEmail">Customer email address</label>
          <input id="customerEmail" name="customerEmail" type="email" maxlength={320} value={form.customerEmail} />
          <label for="subject">Subject</label>
          <input id="subject" name="subject" type="text" maxlength={500} value={form.subject} />
          <label for="message">Their message <span class="hint">treated as data only</span></label>
          <textarea id="message" name="message" maxlength={50000}>{form.message}</textarea>
          <button name="action" value="read" class="secondary" disabled={!aiReady}>Read the email with AI</button>
          {!aiReady && <span class="hint"> Save a Claude API key under Suppliers and API keys to use this.</span>}
        </div>
        <div class="card">
          <h2>Items</h2>
          <label for="mode">How to price</label>
          <select id="mode" name="mode">
            <option value="order" selected={form.mode === "order"}>One order: garments combine for the quantity tier, hats combine separately</option>
            <option value="options" selected={form.mode === "options"}>Options to compare: each item priced at its own quantity</option>
          </select>
          <table>
            <thead><tr><th>Type</th><th>Description</th><th>Brand</th><th>Style</th><th>Color (S&amp;S name)</th><th>Locations</th><th>Sizes</th><th>Or total qty</th></tr></thead>
            <tbody>
              {form.items.map((item, i) => (
                <tr>
                  <td><select name={`item${i}_kind`} aria-label={`Item ${i + 1} type`}><option value="garment" selected={item.kind !== "hat"}>Garment</option><option value="hat" selected={item.kind === "hat"}>Hat</option></select></td>
                  <td><input name={`item${i}_description`} type="text" maxlength={120} value={item.description} aria-label={`Item ${i + 1} description`} /></td>
                  <td><input name={`item${i}_brand`} type="text" maxlength={60} value={item.brand} aria-label={`Item ${i + 1} brand`} /></td>
                  <td><input name={`item${i}_style`} type="text" maxlength={40} value={item.style} aria-label={`Item ${i + 1} style`} /></td>
                  <td><input name={`item${i}_color`} type="text" maxlength={60} value={item.color} aria-label={`Item ${i + 1} color`} /></td>
                  <td><input name={`item${i}_locations`} type="number" min="1" max="6" value={item.locations} aria-label={`Item ${i + 1} print locations`} /></td>
                  <td><input name={`item${i}_sizes`} type="text" maxlength={300} placeholder="S 2, M 6, XL 1" value={item.sizes} aria-label={`Item ${i + 1} sizes`} /></td>
                  <td><input name={`item${i}_quantity`} type="number" min="1" value={item.quantity} aria-label={`Item ${i + 1} total quantity`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <label for="questions">Questions to ask the customer <span class="hint">one per line; anything mentioning a price is dropped</span></label>
          <textarea id="questions" name="questions" maxlength={2000} style="min-height:80px">{form.questions}</textarea>
          <label><input type="checkbox" name="turnaround" checked={form.turnaround} /> They asked about turnaround time</label>
          <button name="action" value="price">Price it and write the draft</button>
        </div>
      </form>
    </Page>,
    status as 200,
  );
}

quoteRoutes.get("/quotes/new", async (c) => {
  const form = blankForm();
  const inboundId = Number(c.req.query("inbound"));
  const m = Number.isInteger(inboundId) && inboundId > 0 ? await getInbound(c.env, inboundId) : null;
  if (m) {
    form.customerName = m.senderName;
    form.customerEmail = m.channel === "email" ? m.senderAddress : "";
    form.subject = m.subject;
    form.message = m.body;
  }
  return newQuotePage(c, form);
});

quoteRoutes.post("/quotes/new", async (c) => {
  const raw = await formText(c);
  const form = readForm(raw);
  const actor = actorFor(c.get("user"));

  if (raw.action === "read") {
    if (!form.message.trim()) return newQuotePage(c, form, "Paste the customer's message first.", 400);
    const apiKey = await getSecret(c.env, "ANTHROPIC_API_KEY").catch(() => null);
    if (!apiKey) return newQuotePage(c, form, "No Claude API key is saved yet.", 400);
    try {
      const ai = await getSettings(c.env, "ai");
      const extracted = await extractQuoteRequest(apiKey, { from: form.customerName || form.customerEmail, subject: form.subject, body: form.message }, ai.instructions);
      await audit(c.env, actor, "quote.ai_read", "quote_request", null, { isQuoteRequest: extracted.isQuoteRequest, items: extracted.items.length, mode: extracted.mode });
      const next = fromExtracted(form, extracted);
      if (!extracted.isQuoteRequest) next.aiSummary = `${extracted.summary} (This doesn't look like a quote request.)`;
      return newQuotePage(c, next);
    } catch (error) {
      await logError(c.env, "quote.ai_read", error);
      return newQuotePage(c, form, "The AI couldn't read this email right now. Fill in the items by hand.", 502);
    }
  }

  let request: QuoteRequest;
  try {
    request = toRequest(form);
  } catch (error) {
    if (error instanceof FormError) return newQuotePage(c, form, error.message, 400);
    throw error;
  }

  const id = await draftQuote(c.env, actor, {
    channel: "manual",
    sourceLink: "",
    customerName: form.customerName,
    customerEmail: form.customerEmail,
    subject: form.subject,
    customerMessage: form.message,
    request,
    questions: form.questions.split("\n"),
    askedAboutTurnaround: form.turnaround,
  });
  return c.redirect(`/quotes/${id}`, 303);
});

/* ---------- One draft ---------- */

async function needsManager(c: AppContext, garments: number, hats: number) {
  const ai = await getSettings(c.env, "ai");
  return garments + hats > ai.flagForReviewAboveQuantity;
}

async function draftPage(c: AppContext, id: number, error?: string, status = 200) {
  const draft = await getDraft(c.env, id);
  if (!draft) return c.notFound();
  const tz = c.get("timeZone");
  const user = c.get("user");
  const decided = draft.status === "approved" || draft.status === "rejected";
  const large = await needsManager(c, draft.result.garmentQuantity, draft.result.hatQuantity);
  const mayApprove = !large || can(user.role, "logs.view");
  const flags = [...draft.result.flags, ...draft.result.lines.flatMap((line, i) => line.flags.map((flag) => `Item ${i + 1}: ${flag}`))];
  return c.html(
    <Page title={`Quote ${draft.id}`} user={user} path="/quotes">
      <h1>Quote for {draft.customerName || draft.customerEmail || `customer ${draft.id}`}</h1>
      <p class="lead">
        <span class={`pill ${STATUS_PILL[draft.status]}`}>{STATUS_LABEL[draft.status]}</span>
        {draft.decidedAt && ` ${formatTime(draft.decidedAt, tz)}${draft.decidedBy ? ` by ${draft.decidedBy}` : ""}`}
      </p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      {flags.length > 0 && (
        <div class="notice warn" role="status">
          Check before approving:
          <ul>{flags.map((flag) => <li>{flag}</li>)}</ul>
        </div>
      )}
      <div class="card">
        <h2>Prices</h2>
        <p class="hint">
          {draft.result.mode === "order" ? `One order: ${draft.result.garmentQuantity} garments priced together` : "Options: each priced at its own quantity"}
          {draft.result.mode === "order" && draft.result.hatQuantity > 0 && `, ${draft.result.hatQuantity} hats priced together`}.
        </p>
        <table>
          <thead><tr><th>Item</th><th>Qty</th><th>Locations</th><th>Tier</th><th>Price each</th><th>Item total</th></tr></thead>
          <tbody>
            {draft.result.lines.map((line) => (
              <tr>
                <td>{line.description}<br /><span class="hint">{`${line.brand} ${line.style} · ${line.color}`}{line.kind === "hat" ? " · hat" : ""}</span></td>
                <td>{line.quantity ?? "—"}</td>
                <td>{line.locations}</td>
                <td>{line.tier ?? "—"}</td>
                <td>{line.bands.length ? line.bands.map((band) => <div>{`${bandLabel(band)}: ${money.format(band.unitPrice)}`}</div>) : "Not priced"}</td>
                <td>{line.total === null ? "—" : money.format(line.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {draft.result.subtotal !== null && <p><strong>Order total before tax: {money.format(draft.result.subtotal)}</strong></p>}
      </div>
      <div class="card">
        <h2>Reply draft</h2>
        <p class="hint">
          {`${CHANNEL_LABEL[draft.channel]}`}
          {draft.customerEmail && ` · To: ${draft.customerEmail}`}
          {draft.subject && ` · ${draft.channel === "email" ? "Re: " : ""}${draft.subject}`}
          {draft.sourceLink && <> · <a href={draft.sourceLink} rel="noopener noreferrer" target="_blank">Open the original</a></>}
        </p>
        <form method="post" action={`/quotes/${draft.id}/text`}>
          <textarea name="text" maxlength={20000} disabled={decided} aria-label="Reply draft" style="min-height:320px">{draft.draftText}</textarea>
          {!decided && <button class="secondary">Save changes</button>}
        </form>
        {!decided && (
          <>
            <form method="post" action={`/quotes/${draft.id}/approve`}>
              {flags.length > 0 && <label><input type="checkbox" name="checked" required /> I checked every flagged item and the prices in the draft</label>}
              {mayApprove ? <button>Approve this reply</button> : <p class="hint">This is a large order, so a manager or owner approves it.</p>}
            </form>
            <form method="post" action={`/quotes/${draft.id}/reject`}>
              <button class="danger">Reject</button>
            </form>
          </>
        )}
        <p class="hint">Approving marks the reply as ready to send. Nothing is sent from this app: copy the approved text into {SEND_FROM[draft.channel]}.</p>
      </div>
      {draft.customerMessage && (
        <div class="card">
          <h2>Customer's message</h2>
          <pre style="white-space:pre-wrap">{draft.customerMessage}</pre>
        </div>
      )}
    </Page>,
    status as 200,
  );
}

function draftId(c: AppContext): number | null {
  const id = Number(c.req.param("id"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

quoteRoutes.get("/quotes/:id", (c) => {
  const id = draftId(c);
  return id ? draftPage(c, id) : c.notFound();
});

quoteRoutes.post("/quotes/:id/text", async (c) => {
  const id = draftId(c);
  if (!id) return c.notFound();
  const f = await formText(c);
  const text = (f.text ?? "").replace(/\r\n/g, "\n").slice(0, 20_000);
  if (!text.trim()) return draftPage(c, id, "The reply can't be empty.", 400);
  try {
    await updateDraftText(c.env, actorFor(c.get("user")), id, text);
  } catch (error) {
    if (error instanceof DraftDecidedError) return draftPage(c, id, error.message, 409);
    throw error;
  }
  return redirectWithNotice(c, `/quotes/${id}`, "saved");
});

quoteRoutes.post("/quotes/:id/approve", async (c) => {
  const id = draftId(c);
  if (!id) return c.notFound();
  const draft = await getDraft(c.env, id);
  if (!draft) return c.notFound();
  const f = await formText(c);
  const flagged = draft.result.flags.length > 0 || draft.result.lines.some((line) => line.flags.length > 0);
  if (flagged && f.checked !== "on") return draftPage(c, id, "Tick the box to confirm you checked the flagged items.", 400);
  if ((await needsManager(c, draft.result.garmentQuantity, draft.result.hatQuantity)) && !can(c.get("user").role, "logs.view")) {
    return draftPage(c, id, "A manager or owner needs to approve large orders.", 403);
  }
  try {
    await decideDraft(c.env, actorFor(c.get("user")), id, "approved");
  } catch (error) {
    if (error instanceof DraftDecidedError) return draftPage(c, id, error.message, 409);
    throw error;
  }
  return redirectWithNotice(c, `/quotes/${id}`, "updated");
});

quoteRoutes.post("/quotes/:id/reject", async (c) => {
  const id = draftId(c);
  if (!id) return c.notFound();
  if (!(await getDraft(c.env, id))) return c.notFound();
  try {
    await decideDraft(c.env, actorFor(c.get("user")), id, "rejected");
  } catch (error) {
    if (error instanceof DraftDecidedError) return draftPage(c, id, error.message, 409);
    throw error;
  }
  return redirectWithNotice(c, `/quotes/${id}`, "updated");
});
