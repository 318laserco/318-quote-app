import { Hono } from "hono";
import type { AppContext, AppEnv } from "../app-types";
import { formText, noticeFrom, redirectWithNotice } from "../app-types";
import { actorFor } from "../lib/auth";
import { can } from "../lib/permissions";
import { deleteSecret, isSecretName, listSecretStatus, SecretsNotConfiguredError, setSecret, type SecretStatus } from "../lib/secrets";
import { requirePermission } from "../middleware";
import { formatTime, Notice, Page } from "../views/layout";

export const supplierRoutes = new Hono<AppEnv>();
supplierRoutes.use("/settings/suppliers", requirePermission("suppliers.view"));
supplierRoutes.use("/settings/suppliers/*", requirePermission("secrets.manage"));

function SecretTable({ secrets, editable, tz }: { secrets: SecretStatus[]; editable: boolean; tz: string }) {
  return (
    <table>
      <thead><tr><th>Credential</th><th>Status</th><th>Last changed</th>{editable && <th>Change</th>}</tr></thead>
      <tbody>
        {secrets.map((s) => (
          <tr>
            <td>{s.description}</td>
            <td>{s.isSet ? <span class="pill ok">Saved</span> : <span class="pill warn">Not set</span>}</td>
            <td>{s.isSet ? `${formatTime(s.updatedAt, tz)}${s.updatedBy ? ` by ${s.updatedBy}` : ""}` : "—"}</td>
            {editable && (
              <td>
                <form method="post" action={`/settings/suppliers/${s.name}`}>
                  <input name="value" type="password" autocomplete="off" required aria-label={`New value for ${s.description}`} />
                  <button class="secondary">{s.isSet ? "Replace" : "Save"}</button>
                </form>
                {s.isSet && (
                  <form method="post" action={`/settings/suppliers/${s.name}/delete`}>
                    <button class="danger">Remove</button>
                  </form>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

async function render(c: AppContext, error?: string) {
  const user = c.get("user");
  const tz = c.get("timeZone");
  const all = await listSecretStatus(c.env);
  const editable = can(user.role, "secrets.manage");
  return c.html(
    <Page title="Suppliers and API keys" user={user} path="/settings/suppliers">
      <h1>Suppliers and API keys</h1>
      <p class="lead">Keys are encrypted on the server. Once saved they can be replaced or removed, but never shown again, and they are never sent to the AI or to customers.</p>
      {!c.env.SECRETS_MASTER_KEY && <Notice kind="warn" text="Encryption isn't configured on this server yet (SECRETS_MASTER_KEY), so keys can't be saved." />}
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      <div class="card">
        <h2>S&amp;S Activewear</h2>
        <p class="hint">Quotes use these to check each size's cost and stock (read only; nothing is ordered).</p>
        <SecretTable secrets={all.filter((s) => s.name.startsWith("SS_"))} editable={editable} tz={tz} />
      </div>
      <div class="card">
        <h2>Claude (optional)</h2>
        <p class="hint">Not needed. Customer messages are read by Cloudflare's built-in AI, which is free up to a daily allowance. Save a Claude key here only if you ever want the paid Claude model instead.</p>
        <SecretTable secrets={all.filter((s) => s.name === "ANTHROPIC_API_KEY")} editable={editable} tz={tz} />
      </div>
      <div class="card">
        <h2>Microsoft 365 (email inbox)</h2>
        <p class="hint">From the Entra app registration. The app only reads the inbox to draft quotes; it can't send, move or delete mail.</p>
        <SecretTable secrets={all.filter((s) => s.name.startsWith("MS_"))} editable={editable} tz={tz} />
      </div>
      <div class="card">
        <h2>Facebook Messenger</h2>
        <p class="hint">From the Meta app. The app secret checks that messages really come from Facebook; the page token is used only to look up a customer's name.</p>
        <SecretTable secrets={all.filter((s) => s.name.startsWith("META_"))} editable={editable} tz={tz} />
      </div>
    </Page>,
    error ? 400 : 200,
  );
}

supplierRoutes.get("/settings/suppliers", (c) => render(c));

supplierRoutes.post("/settings/suppliers/:name", async (c) => {
  const name = c.req.param("name");
  if (!isSecretName(name)) return c.notFound();
  const f = await formText(c);
  try {
    await setSecret(c.env, actorFor(c.get("user")), name, f.value ?? "");
  } catch (error) {
    if (error instanceof SecretsNotConfiguredError) return render(c, error.message);
    if (error instanceof Error && /required|too long/.test(error.message)) return render(c, error.message);
    throw error;
  }
  return redirectWithNotice(c, "/settings/suppliers", "saved");
});

supplierRoutes.post("/settings/suppliers/:name/delete", async (c) => {
  const name = c.req.param("name");
  if (!isSecretName(name)) return c.notFound();
  await deleteSecret(c.env, actorFor(c.get("user")), name);
  return redirectWithNotice(c, "/settings/suppliers", "removed");
});
