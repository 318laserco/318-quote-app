import { Hono } from "hono";
import type { AppContext, AppEnv } from "../app-types";
import { formText, noticeFrom, redirectWithNotice } from "../app-types";
import { actorFor } from "../lib/auth";
import { MIN_PASSWORD_LENGTH } from "../lib/passwords";
import { ROLE_LABELS, ROLES } from "../lib/permissions";
import { addMember, changeRole, listTeam, resetPassword, setActive, TeamError } from "../lib/team";
import { passwordModeOnly, requirePermission } from "../middleware";
import { formatTime, Notice, Page } from "../views/layout";

export const teamRoutes = new Hono<AppEnv>();
teamRoutes.use("/settings/team", passwordModeOnly, requirePermission("team.manage"));
teamRoutes.use("/settings/team/*", passwordModeOnly, requirePermission("team.manage"));

async function render(c: AppContext, error?: string) {
  const user = c.get("user");
  const team = await listTeam(c.env);
  const tz = c.get("timeZone");
  return c.html(
    <Page title="Team and access" user={user} path="/settings/team">
      <h1>Team and access</h1>
      <p class="lead">Owners manage everything. Managers can edit AI instructions and view logs. Staff work the inbox.</p>
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      <table class="card">
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Added</th><th>Actions</th></tr></thead>
        <tbody>
          {team.map((m) => (
            <tr>
              <td>{m.name}</td>
              <td>{m.email}</td>
              <td>
                <form method="post" action={`/settings/team/${m.id}/role`}>
                  <select name="role" aria-label={`Role for ${m.name}`}>
                    {ROLES.map((r) => <option value={r} selected={m.role === r}>{ROLE_LABELS[r]}</option>)}
                  </select>{" "}
                  <button class="secondary">Change</button>
                </form>
              </td>
              <td>{m.active ? <span class="pill ok">Active</span> : <span class="pill off">Deactivated</span>}</td>
              <td>{formatTime(m.createdAt, tz)}</td>
              <td>
                {m.id !== user.id && (
                  <form method="post" action={`/settings/team/${m.id}/active`}>
                    <input type="hidden" name="active" value={m.active ? "0" : "1"} />
                    <button class={m.active ? "danger" : "secondary"}>{m.active ? "Deactivate" : "Reactivate"}</button>
                  </form>
                )}
                <details>
                  <summary>Reset password</summary>
                  <form method="post" action={`/settings/team/${m.id}/reset`}>
                    <input name="temporaryPassword" type="password" autocomplete="new-password" minlength={MIN_PASSWORD_LENGTH} required aria-label="Temporary password" />
                    <button class="secondary">Reset</button>
                  </form>
                </details>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <form method="post" action="/settings/team" class="card">
        <h2>Add a team member</h2>
        <label for="name">Name</label>
        <input id="name" name="name" type="text" required maxlength={100} />
        <label for="email">Email</label>
        <input id="email" name="email" type="email" required />
        <label for="role">Role</label>
        <select id="role" name="role">{ROLES.map((r) => <option value={r} selected={r === "staff"}>{ROLE_LABELS[r]}</option>)}</select>
        <label for="temporaryPassword">Temporary password <span class="hint">at least {MIN_PASSWORD_LENGTH} characters; they change it at first sign-in</span></label>
        <input id="temporaryPassword" name="temporaryPassword" type="password" autocomplete="new-password" minlength={MIN_PASSWORD_LENGTH} required />
        <button>Add team member</button>
      </form>
    </Page>,
    error ? 400 : 200,
  );
}

async function attempt(c: AppContext, action: () => Promise<void>, notice: "added" | "updated" | "reset") {
  try {
    await action();
    return redirectWithNotice(c, "/settings/team", notice);
  } catch (error) {
    if (error instanceof TeamError) return render(c, error.message);
    throw error;
  }
}

const idParam = (c: AppContext) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) throw new TeamError("That team member no longer exists.");
  return id;
};

teamRoutes.get("/settings/team", (c) => render(c));
teamRoutes.post("/settings/team", async (c) => {
  const f = await formText(c);
  return attempt(c, () => addMember(c.env, actorFor(c.get("user")), { email: f.email ?? "", name: f.name ?? "", role: f.role ?? "", temporaryPassword: f.temporaryPassword ?? "" }), "added");
});
teamRoutes.post("/settings/team/:id/role", async (c) => {
  const f = await formText(c);
  return attempt(c, () => changeRole(c.env, actorFor(c.get("user")), idParam(c), f.role ?? ""), "updated");
});
teamRoutes.post("/settings/team/:id/active", async (c) => {
  const f = await formText(c);
  return attempt(c, () => setActive(c.env, actorFor(c.get("user")), idParam(c), f.active === "1"), "updated");
});
teamRoutes.post("/settings/team/:id/reset", async (c) => {
  const f = await formText(c);
  return attempt(c, () => resetPassword(c.env, actorFor(c.get("user")), idParam(c), f.temporaryPassword ?? ""), "reset");
});
