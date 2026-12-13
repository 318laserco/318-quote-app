import { Hono } from "hono";
import type { AppEnv } from "../app-types";
import { noticeFrom } from "../app-types";
import { countOpenErrors } from "../lib/errors";
import { can } from "../lib/permissions";
import { listSecretStatus } from "../lib/secrets";
import { getSettings } from "../lib/settings";
import { Notice, Page } from "../views/layout";

export const homeRoutes = new Hono<AppEnv>();

homeRoutes.get("/", async (c) => {
  const user = c.get("user");
  const [openErrors, secrets, margins, autoReplies] = await Promise.all([countOpenErrors(c.env), listSecretStatus(c.env), getSettings(c.env, "margins"), getSettings(c.env, "autoReplies")]);
  const autoOn = Object.values(autoReplies.enabled).filter(Boolean).length;
  const ssReady = secrets.filter((s) => s.name.startsWith("SS_")).every((s) => s.isSet);
  const showSetup = can(user.role, "settings.view");
  return c.html(
    <Page title="Overview" user={user} path="/">
      <h1>Overview</h1>
      <p class="lead">Start a quote from a customer email under <a href="/quotes">Quote drafts</a>. Every reply waits for an employee to approve it.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      {showSetup && (
        <div class="grid">
          <div class="card stat">
            <span class="hint">S&amp;S Activewear connection</span>
            <strong>{ssReady ? "Keys saved" : "Not set up"}</strong>
            <a href="/settings/suppliers">Supplier settings</a>
          </div>
          <div class="card stat">
            <span class="hint">Minimum profit margin</span>
            <strong>{margins.minimumMarginPercent === null ? "Not set" : `${margins.minimumMarginPercent}%`}</strong>
            <a href="/settings/margins">Margin settings</a>
          </div>
          <div class="card stat">
            <span class="hint">Open errors</span>
            <strong>{openErrors}</strong>
            <a href="/logs/errors">Error log</a>
          </div>
          <div class="card stat">
            <span class="hint">Automatic replies</span>
            <strong>{autoOn === 0 ? "All off" : `${autoOn} on`}</strong>
            <a href="/settings/auto-replies">Review settings</a>
          </div>
        </div>
      )}
    </Page>,
  );
});
