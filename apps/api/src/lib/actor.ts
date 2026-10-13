import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { AppError } from "./errors";
import { timingSafeEqual } from "./auth";
import { SESSION_COOKIE, verifySessionCookie } from "./session";
import { authRepository } from "../modules/auth/auth.repository";

/**
 * Actor identity for mutations. Two ways in, both funneled to a single shape:
 * - Bearer `ADMIN_TOKEN` (break-glass; kept for CLI/scripts/tests)
 * - A verified `gh_session` cookie (human sign-in via magic link / GitHub)
 *
 * Seed #4: every mutation reads `c.get("actor")` from this one accessor, so a
 * later `getTenant(c)` is a one-liner change in the same place.
 */
export type Actor = { kind: "admin" } | { kind: "user"; user: { id: string; email: string; handle: string; createdAt: number } };

/** Seed #2: derive the authorship stamp from the current actor (null for admin/scripts). */
export function createdByOf(actor: Actor | undefined): string | undefined {
  return actor?.kind === "user" ? actor.user.id : undefined;
}

/** Ownership rule: admins can do anything; users only mutate rows they created. */
export function isOwner(
  actor: Actor | undefined,
  createdBy: string | null | undefined,
): boolean {
  return (
    actor?.kind === "admin" || (actor?.kind === "user" && createdBy === actor.user.id)
  );
}

/** Throws 403 unless the actor owns the resource (or is admin). */
export function requireOwnership(
  actor: Actor | undefined,
  createdBy: string | null | undefined,
): void {
  if (!isOwner(actor, createdBy)) {
    throw new AppError(403, "you can only modify resources you created", "not_owner");
  }
}

export type AppVariables = { actor: Actor };

type AuthContext = Context<{ Bindings: Env; Variables: AppVariables }>;

export async function resolveActor(c: AuthContext): Promise<Actor> {
  const authz = c.req.header("authorization");
  if (authz) {
    const [scheme, token] = authz.split(" ");
    if (scheme === "Bearer" && token && c.env.ADMIN_TOKEN && timingSafeEqual(token, c.env.ADMIN_TOKEN)) {
      return { kind: "admin" };
    }
  }
  const secret = c.env.SESSION_SECRET;
  if (secret) {
    const cookie = getCookie(c, SESSION_COOKIE);
    const payload = cookie ? await verifySessionCookie(cookie, secret) : null;
    if (payload) {
      const [row] = await authRepository(c.env).findUserById(payload.uid);
      if (row) {
        return {
          kind: "user",
          user: { id: row.id, email: row.email, handle: row.handle, createdAt: row.createdAt },
        };
      }
    }
  }
  throw new Error("unauthorized");
}

/** 401 if neither the admin token nor a valid session is present. */
export async function requireActor(c: AuthContext, next: Next): Promise<Response | void> {
  try {
    const actor = await resolveActor(c);
    c.set("actor", actor);
    await next();
  } catch {
    return c.json({ error: "unauthorized" }, 401);
  }
}