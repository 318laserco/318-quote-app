import { Hono } from "hono";
import type { AppContext, AppEnv } from "../app-types";
import { formText, noticeFrom, redirectWithNotice } from "../app-types";
import { actorFor } from "../lib/auth";
import { can } from "../lib/permissions";
import { deleteSecret, isSecretName, listSecretStatus, SecretsNotConfiguredError, setSecret } from "../lib/secrets";
import { requirePermission } from "../middleware";
import { formatTime, Notice, Page } from "../views/layout";

export const supplierRoutes = new Hono<AppEnv>();
supplierRoutes.use("/settings/suppliers", requirePermission("suppliers.view"));
supplierRoutes.use("/settings/suppliers/*", requirePermission("secrets.manage"));

async function render(c: AppContext, error?: string) {
  const user = c.get("user");
  const tz = c.get("timeZone");
  const secrets = (await listSecretStatus(c.env)).filter((s) => s.name.startsWith("SS_"));
  const editable = can(user.role, "secrets.manage");
  return c.html(
    <Page title="Suppliers" user={user} path="/settings/suppliers">
      <h1>Suppliers</h1>
      <p class="lead">Keys are encrypted on the server. Once saved they can be replaced or removed, but never shown again, and they are never sent to the AI or to customers.</p>
      {!c.env.SECRETS_MASTER_KEY && <Notice kind="warn" text="Encryption isn't configured on this server yet (SECRETS_MASTER_KEY), so keys can't be saved." />}
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      <div class="card">
        <h2>S&amp;S Activewear</h2>
        <p class="hint">Live stock and cost checks start in Phase 1. Until then nothing calls S&amp;S from this app.</p>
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
