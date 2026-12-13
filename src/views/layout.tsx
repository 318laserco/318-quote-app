import type { Child } from "hono/jsx";
import type { CurrentUser } from "../lib/auth";
import { can, ROLE_LABELS, type Permission } from "../lib/permissions";

type NavItem = { href: string; label: string; permission: Permission };
const NAV: { heading: string; items: NavItem[] }[] = [
  { heading: "Work", items: [{ href: "/", label: "Overview", permission: "inbox.work" }, { href: "/quotes", label: "Quote drafts", permission: "inbox.work" }, { href: "/inbox", label: "Incoming messages", permission: "inbox.work" }] },
  {
    heading: "Settings",
    items: [
      { href: "/settings/team", label: "Team and access", permission: "team.manage" },
      { href: "/settings/suppliers", label: "Suppliers and API keys", permission: "suppliers.view" },
      { href: "/settings/quote-replies", label: "Quote replies", permission: "settings.view" },
      { href: "/settings/automation", label: "Automatic drafting", permission: "settings.view" },
      { href: "/settings/margins", label: "Profit margins", permission: "settings.view" },
      { href: "/settings/ai", label: "AI instructions", permission: "ai.manage" },
      { href: "/settings/auto-replies", label: "Automatic replies", permission: "settings.view" },
      { href: "/settings/general", label: "Business details", permission: "settings.view" },
    ],
  },
  {
    heading: "Records",
    items: [
      { href: "/logs/audit", label: "Audit log", permission: "logs.view" },
      { href: "/logs/errors", label: "Error log", permission: "logs.view" },
    ],
  },
];

export function Notice({ kind, text }: { kind: "ok" | "error" | "warn"; text?: string | null }) {
  if (!text) return null;
  return <div class={`notice ${kind}`} role={kind === "error" ? "alert" : "status"}>{text}</div>;
}

export function Page({ title, user, path, children }: { title: string; user: CurrentUser | null; path: string; children: Child }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>{`${title} · 318 Quote Desk`}</title>
        <link rel="stylesheet" href="/app.css" />
      </head>
      <body>
        <header class="top">
          <a class="brand" href="/">318 Quote Desk</a>
          {user && (
            <form method="post" action="/logout">
              <span>{user.name} · {ROLE_LABELS[user.role]} </span>
              {!user.viaAccess && <a href="/account/password" style="margin:0 12px">Password</a>}
              <button class="secondary" style="margin:0">Sign out</button>
            </form>
          )}
        </header>
        {user ? (
          <div class="shell">
            <nav class="side" aria-label="Main">
              {NAV.map((group) => {
                const items = group.items.filter((item) => can(user.role, item.permission) && !(user.viaAccess && item.href === "/settings/team"));
                if (!items.length) return null;
                return (
                  <>
                    <h4>{group.heading}</h4>
                    {items.map((item) => (
                      <a href={item.href} class={path === item.href ? "active" : ""} aria-current={path === item.href ? "page" : undefined}>{item.label}</a>
                    ))}
                  </>
                );
              })}
            </nav>
            <main>{children}</main>
          </div>
        ) : (
          <main>{children}</main>
        )}
      </body>
    </html>
  );
}

export function formatTime(ms: number | null, timeZone: string): string {
  if (ms === null) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "medium", timeStyle: "short" }).format(new Date(ms));
}
