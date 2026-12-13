import { Hono } from "hono";
import type { AppEnv } from "../app-types";
import { noticeFrom, redirectWithNotice } from "../app-types";
import { listAudit } from "../lib/audit";
import { actorFor } from "../lib/auth";
import { listErrors, resolveError } from "../lib/errors";
import { can } from "../lib/permissions";
import { requirePermission } from "../middleware";
import { formatTime, Notice, Page } from "../views/layout";

export const logRoutes = new Hono<AppEnv>();

function prettyJson(json: string): string {
  try {
    const value = JSON.parse(json);
    return value && typeof value === "object" && Object.keys(value).length === 0 ? "" : JSON.stringify(value, null, 1);
  } catch {
    return json;
  }
}

logRoutes.get("/logs/audit", requirePermission("logs.view"), async (c) => {
  const before = Number(c.req.query("before"));
  const entries = await listAudit(c.env, 200, Number.isInteger(before) && before > 0 ? before : undefined);
  const tz = c.get("timeZone");
  const last = entries.at(-1);
  return c.html(
    <Page title="Audit log" user={c.get("user")} path="/logs/audit">
      <h1>Audit log</h1>
      <p class="lead">Every sign-in, setting change and key change, newest first. Entries can't be edited or deleted.</p>
      <table class="card">
        <thead><tr><th>When</th><th>Who</th><th>What</th><th>Item</th><th>Details</th></tr></thead>
        <tbody>
          {entries.map((e) => (
            <tr>
              <td>{formatTime(e.at, tz)}</td>
              <td>{e.actor_label}</td>
              <td><code>{e.action}</code></td>
              <td>{e.entity_type ? `${e.entity_type} ${e.entity_id ?? ""}` : ""}</td>
              <td><pre>{prettyJson(e.details_json)}</pre></td>
            </tr>
          ))}
        </tbody>
      </table>
      {entries.length === 200 && last && <a class="button" href={`/logs/audit?before=${last.id}`}>Older entries</a>}
    </Page>,
  );
});

logRoutes.get("/logs/errors", requirePermission("logs.view"), async (c) => {
  const showAll = c.req.query("all") === "1";
  const entries = await listErrors(c.env, showAll);
  const tz = c.get("timeZone");
  const canResolve = can(c.get("user").role, "errors.resolve");
  return c.html(
    <Page title="Error log" user={c.get("user")} path="/logs/errors">
      <h1>Error log</h1>
      <p class="lead">Problems the app hit, such as a supplier or inbox connection failing. {showAll ? <a href="/logs/errors">Show open only</a> : <a href="/logs/errors?all=1">Show resolved too</a>}</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      {entries.length === 0 ? (
        <div class="card">No {showAll ? "" : "open "}errors.</div>
      ) : (
        <table class="card">
          <thead><tr><th>When</th><th>Where</th><th>Message</th><th>Details</th><th>Status</th></tr></thead>
          <tbody>
            {entries.map((e) => (
              <tr>
                <td>{formatTime(e.at, tz)}</td>
                <td>{e.source}</td>
                <td>{e.message}</td>
                <td><pre>{prettyJson(e.details_json)}</pre></td>
                <td>
                  {e.resolved_at ? (
                    <span class="pill ok">Resolved {e.resolved_by_name ? `by ${e.resolved_by_name}` : ""}</span>
                  ) : canResolve ? (
                    <form method="post" action={`/logs/errors/${e.id}/resolve`}><button class="secondary">Mark resolved</button></form>
                  ) : (
                    <span class="pill warn">Open</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Page>,
  );
});

logRoutes.post("/logs/errors/:id/resolve", requirePermission("errors.resolve"), async (c) => {
  const id = Number(c.req.param("id"));
  if (Number.isInteger(id) && id > 0) await resolveError(c.env, actorFor(c.get("user")), id);
  return redirectWithNotice(c, "/logs/errors", "resolved");
});
