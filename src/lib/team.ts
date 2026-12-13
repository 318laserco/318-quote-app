import type { Env } from "../env";
import { audit, type Actor } from "./audit";
import { hashPassword, passwordProblem } from "./passwords";
import { isRole, type Role } from "./permissions";

export type TeamMember = { id: number; email: string; name: string; role: Role; active: boolean; createdAt: number };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function listTeam(env: Env): Promise<TeamMember[]> {
  const rows = await env.DB.prepare("SELECT id, email, name, role, active, created_at FROM users ORDER BY active DESC, name COLLATE NOCASE")
    .all<{ id: number; email: string; name: string; role: Role; active: number; created_at: number }>();
  return rows.results.map((r) => ({ id: r.id, email: r.email, name: r.name, role: r.role, active: r.active === 1, createdAt: r.created_at }));
}

export class TeamError extends Error {}

async function activeOwnerCount(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1").first<{ n: number }>();
  return Number(row?.n ?? 0);
}

async function getMember(env: Env, id: number) {
  const row = await env.DB.prepare("SELECT id, email, role, active FROM users WHERE id = ?").bind(id).first<{ id: number; email: string; role: Role; active: number }>();
  if (!row) throw new TeamError("That team member no longer exists.");
  return row;
}

/** Adds an employee with a temporary password they must change at first sign-in. */
export async function addMember(env: Env, actor: Actor, input: { email: string; name: string; role: string; temporaryPassword: string }): Promise<void> {
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  if (!EMAIL.test(email) || email.length > 254) throw new TeamError("Enter a valid email address.");
  if (!name || name.length > 100) throw new TeamError("Enter a name of 100 characters or fewer.");
  if (!isRole(input.role)) throw new TeamError("Choose a role.");
  const problem = passwordProblem(input.temporaryPassword);
  if (problem) throw new TeamError(problem);
  const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) throw new TeamError("Someone with that email is already on the team.");
  const now = Date.now();
  const result = await env.DB.prepare(
    "INSERT INTO users (email, name, role, password_hash, active, must_change_password, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, ?, ?)",
  ).bind(email, name, input.role, await hashPassword(input.temporaryPassword), now, now).run();
  await audit(env, actor, "user.add", "user", String(result.meta.last_row_id), { email, name, role: input.role });
}

export async function changeRole(env: Env, actor: Actor, id: number, role: string): Promise<void> {
  if (!isRole(role)) throw new TeamError("Choose a role.");
  const member = await getMember(env, id);
  if (member.role === role) return;
  if (member.role === "owner" && member.active === 1 && (await activeOwnerCount(env)) <= 1) throw new TeamError("The last active owner can't be changed to another role.");
  await env.DB.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").bind(role, Date.now(), id).run();
  await audit(env, actor, "user.role_change", "user", String(id), { from: member.role, to: role });
}

export async function setActive(env: Env, actor: Actor, id: number, active: boolean): Promise<void> {
  const member = await getMember(env, id);
  if ((member.active === 1) === active) return;
  if (!active && member.role === "owner" && (await activeOwnerCount(env)) <= 1) throw new TeamError("The last active owner can't be deactivated.");
  if (!active && member.id === actor.userId) throw new TeamError("You can't deactivate your own account.");
  const statements = [env.DB.prepare("UPDATE users SET active = ?, updated_at = ? WHERE id = ?").bind(active ? 1 : 0, Date.now(), id)];
  if (!active) statements.push(env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id));
  await env.DB.batch(statements);
  await audit(env, actor, active ? "user.reactivate" : "user.deactivate", "user", String(id), { email: member.email });
}

export async function resetPassword(env: Env, actor: Actor, id: number, temporaryPassword: string): Promise<void> {
  const member = await getMember(env, id);
  const problem = passwordProblem(temporaryPassword);
  if (problem) throw new TeamError(problem);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?").bind(await hashPassword(temporaryPassword), Date.now(), id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
  ]);
  await audit(env, actor, "user.password_reset", "user", String(id), { email: member.email });
}
