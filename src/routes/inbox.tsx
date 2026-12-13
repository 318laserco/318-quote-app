import { Hono } from "hono";
import type { AppContext, AppEnv } from "../app-types";
import { noticeFrom, redirectWithNotice } from "../app-types";
import { audit } from "../lib/audit";
import { actorFor } from "../lib/auth";
import { getInbound, listInbound, retryInbound, type InboundChannel, type InboundStatus } from "../lib/inbox/messages";
import { getSettings } from "../lib/settings";
import { requirePermission } from "../middleware";
import { formatTime, Notice, Page } from "../views/layout";

export const inboxRoutes = new Hono<AppEnv>();
inboxRoutes.use("/inbox", requirePermission("inbox.work"));
inboxRoutes.use("/inbox/*", requirePermission("inbox.work"));

const CHANNEL: Record<InboundChannel, string> = { email: "Email", messenger: "Messenger", sms: "Text" };
const STATUS: Record<InboundStatus, { label: string; pill: string }> = {
  pending: { label: "Waiting", pill: "" },
  skipped: { label: "Skipped", pill: "" },
  not_quote: { label: "Not a quote", pill: "" },
  drafted: { label: "Draft made", pill: "ok" },
  failed: { label: "Couldn't draft", pill: "warn" },
};

const preview = (text: string) => (text.length > 140 ? `${text.slice(0, 140)}…` : text);

inboxRoutes.get("/inbox", async (c) => {
  const [rows, automation] = await Promise.all([listInbound(c.env), getSettings(c.env, "automation")]);
  const tz = c.get("timeZone");
  const off = !automation.emailEnabled && !automation.messengerEnabled;
  return c.html(
    <Page title="Incoming messages" user={c.get("user")} path="/inbox">
      <h1>Incoming messages</h1>
      <p class="lead">Everything automatic drafting has seen. Quote requests become drafts in Quote drafts; nothing is sent until someone approves it.</p>
      {off && <Notice kind="warn" text="Automatic drafting is off. An owner can turn it on under Settings, Automatic drafting." />}
      <Notice kind="ok" text={noticeFrom(c)} />
      {rows.length === 0 ? (
        <p class="hint">Nothing yet.</p>
      ) : (
        <table>
          <thead><tr><th>Received</th><th>From</th><th>Message</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr>
                <td>{formatTime(m.receivedAt, tz)}<br /><span class="hint">{CHANNEL[m.channel]}</span></td>
                <td>{m.senderName || m.senderAddress || "Customer"}</td>
                <td><a href={`/inbox/${m.id}`}>{m.subject || preview(m.body)}</a></td>
                <td>
                  <span class={`pill ${STATUS[m.status].pill}`}>{STATUS[m.status].label}</span>
                  {m.draftId && <> <a href={`/quotes/${m.draftId}`}>Open draft</a></>}
                  {m.note && <div class="hint">{preview(m.note)}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>,
  );
});

function inboundId(c: AppContext): number | null {
  const id = Number(c.req.param("id"));
  return Number.isInteger(id) && id > 0 ? id : null;
}

inboxRoutes.get("/inbox/:id", async (c) => {
  const id = inboundId(c);
  const m = id ? await getInbound(c.env, id) : null;
  if (!m) return c.notFound();
  const tz = c.get("timeZone");
  return c.html(
    <Page title="Incoming message" user={c.get("user")} path="/inbox">
      <h1>{m.subject || `${CHANNEL[m.channel]} from ${m.senderName || m.senderAddress || "a customer"}`}</h1>
      <p class="lead">
        <span class={`pill ${STATUS[m.status].pill}`}>{STATUS[m.status].label}</span>
        {` ${CHANNEL[m.channel]} · ${m.senderName ? `${m.senderName} · ` : ""}${m.channel === "messenger" ? "" : m.senderAddress} · ${formatTime(m.receivedAt, tz)}`}
      </p>
      <Notice kind="ok" text={noticeFrom(c)} />
      {m.note && <p>{m.note}</p>}
      <div class="card">
        <h2>Message</h2>
        <pre style="white-space:pre-wrap">{m.body}</pre>
        {m.link && <p><a href={m.link} rel="noopener noreferrer" target="_blank">Open the original</a></p>}
      </div>
      <div class="card">
        {m.draftId && <p><a href={`/quotes/${m.draftId}`}>Open the quote draft</a></p>}
        <p><a href={`/quotes/new?inbound=${m.id}`}>Write a quote by hand from this message</a></p>
        {(m.status === "failed" || m.status === "skipped" || m.status === "not_quote") && (
          <form method="post" action={`/inbox/${m.id}/retry`}>
            <button>Have the AI read it again</button>
            <p class="hint">It will be picked up within a minute and counts toward the daily limit.</p>
          </form>
        )}
      </div>
    </Page>,
  );
});

inboxRoutes.post("/inbox/:id/retry", async (c) => {
  const id = inboundId(c);
  const m = id ? await getInbound(c.env, id) : null;
  if (!m) return c.notFound();
  await retryInbound(c.env, m.id);
  await audit(c.env, actorFor(c.get("user")), "inbox.retry", "inbound_message", String(m.id), { channel: m.channel, previousStatus: m.status });
  return redirectWithNotice(c, `/inbox/${m.id}`, "updated");
});
