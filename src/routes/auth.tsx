import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppContext, AppEnv } from "../app-types";
import { formText, noticeFrom } from "../app-types";
import { authMode, changeOwnPassword, endSession, SESSION_COOKIE, SESSION_TTL_MS, signIn } from "../lib/auth";
import { MIN_PASSWORD_LENGTH } from "../lib/passwords";
import { passwordModeOnly } from "../middleware";
import { Notice, Page } from "../views/layout";

export const authRoutes = new Hono<AppEnv>();

function LoginForm({ error, email }: { error?: string; email?: string }) {
  return (
    <Page title="Sign in" user={null} path="/login">
      <div class="login card">
        <h1>Sign in</h1>
        <p class="lead">318 Laser &amp; Apparel quote desk</p>
        <Notice kind="error" text={error} />
        <form method="post" action="/login">
          <label for="email">Email</label>
          <input id="email" name="email" type="email" autocomplete="username" required value={email ?? ""} />
          <label for="password">Password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required />
          <button>Sign in</button>
        </form>
      </div>
    </Page>
  );
}

authRoutes.get("/login", (c) => (authMode(c.env) === "access" ? c.redirect("/", 303) : c.html(<LoginForm />)));

authRoutes.post("/login", async (c) => {
  if (authMode(c.env) === "access") return c.notFound();
  const form = await formText(c);
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const result = await signIn(c.env, form.email ?? "", form.password ?? "", ip);
  if (!result.ok) return c.html(<LoginForm error={result.message} email={form.email} />, 401);
  setCookie(c, SESSION_COOKIE, result.token, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: SESSION_TTL_MS / 1000 });
  return c.redirect(result.user.mustChangePassword ? "/account/password" : "/", 303);
});

authRoutes.post("/logout", async (c) => {
  if (authMode(c.env) === "access") return c.redirect("/cdn-cgi/access/logout", 303);
  await endSession(c.env, getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  return c.redirect("/login", 303);
});

function PasswordForm({ c, error }: { c: AppContext; error?: string }) {
  const user = c.get("user");
  return (
    <Page title="Change password" user={user} path="/account/password">
      <h1>Change your password</h1>
      {user.mustChangePassword && <Notice kind="warn" text="Choose a new password before you continue." />}
      <Notice kind="ok" text={noticeFrom(c)} />
      <Notice kind="error" text={error} />
      <form method="post" action="/account/password" class="card">
        <label for="current">Current password</label>
        <input id="current" name="current" type="password" autocomplete="current-password" required />
        <label for="next">New password <span class="hint">at least {MIN_PASSWORD_LENGTH} characters</span></label>
        <input id="next" name="next" type="password" autocomplete="new-password" required minlength={MIN_PASSWORD_LENGTH} />
        <button>Change password</button>
      </form>
    </Page>
  );
}

authRoutes.use("/account/password", passwordModeOnly);
authRoutes.get("/account/password", (c) => c.html(<PasswordForm c={c} />));

authRoutes.post("/account/password", async (c) => {
  const form = await formText(c);
  const error = await changeOwnPassword(c.env, c.get("user"), form.current ?? "", form.next ?? "");
  if (error) return c.html(<PasswordForm c={c} error={error} />, 400);
  return c.redirect("/?notice=password", 303);
});
