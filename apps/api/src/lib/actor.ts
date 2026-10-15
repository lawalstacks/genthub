import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { AppError } from "./errors";
import { timingSafeEqual } from "./auth";
import { isAgentToken, parseAgentToken, verifyAgentSecret } from "./agent-auth";
import { SESSION_COOKIE, verifySessionCookie } from "./session";
import { authRepository } from "../modules/auth/auth.repository";
import { agentsRepository } from "../modules/agents/agents.repository";
import { parseStringArray } from "./json";

/**
 * Actor identity for mutations. Four ways in, all funneled to a single shape:
 * - Bearer `ADMIN_TOKEN` (break-glass; kept for CLI/scripts/tests)
 * - Bearer `LEDGER_TOKEN` — the `supervisor` actor (the Thinker, P2): the
 *   platform-wide authority that steers via the ledger (notify verdicts)
 * - Bearer `agt_…` agent token (a non-human runner acting under its own identity)
 * - A verified `gh_session` cookie (human sign-in via magic link / GitHub)
 *
 * Seed #4: every mutation reads `c.get("actor")` from this one accessor, so a
 * later `getTenant(c)` is a one-liner change in the same place.
 */
export type Actor =
  | { kind: "admin" }
  | { kind: "supervisor" }
  | { kind: "user"; user: { id: string; email: string; handle: string; createdAt: number } }
  | {
      kind: "agent";
      agent: {
        id: string;
        name: string;
        trustTier: number;
        /** Lane the agent's credential is permitted to act in. Empty = whole repo. */
        allowedScopes: string[];
      };
    };

/** Seed #2: derive the authorship stamp from the current actor (null for admin/scripts). */
export function createdByOf(actor: Actor | undefined): string | undefined {
  if (actor?.kind === "user") return actor.user.id;
  if (actor?.kind === "agent") return actor.agent.id;
  return undefined;
}

/**
 * Cothink session ownership key (P2 sessions): every thread belongs to exactly
 * one actor — "user:<uuid>" | "agent:<uuid>" | "admin" | "supervisor". The
 * panel's session list, and the history lookup behind it, are scoped by this.
 */
export function sessionKeyOf(actor: Actor): string {
  if (actor.kind === "user") return `user:${actor.user.id}`;
  if (actor.kind === "agent") return `agent:${actor.agent.id}`;
  return actor.kind; // "admin" | "supervisor"
}

/** Ownership rule: admins/supervisor can do anything; users/agents only mutate rows they created. */
export function isOwner(
  actor: Actor | undefined,
  createdBy: string | null | undefined,
): boolean {
  if (actor?.kind === "admin" || actor?.kind === "supervisor") return true;
  if (actor?.kind === "user") return createdBy === actor.user.id;
  if (actor?.kind === "agent") return createdBy === actor.agent.id;
  return false;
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
    if (scheme === "Bearer" && token) {
      if (c.env.ADMIN_TOKEN && timingSafeEqual(token, c.env.ADMIN_TOKEN)) {
        return { kind: "admin" };
      }
      // The platform supervisor (the Thinker) — same authority as admin, a
      // distinct identity so its verdicts are attributable in the ledger.
      if (c.env.LEDGER_TOKEN && timingSafeEqual(token, c.env.LEDGER_TOKEN)) {
        return { kind: "supervisor" };
      }
      if (isAgentToken(token)) {
        const parsed = parseAgentToken(token);
        if (parsed) {
          const [agent] = await agentsRepository(c.env).findByTokenPrefix(parsed.prefix);
          if (agent?.tokenHash && (await verifyAgentSecret(parsed.secret, agent.tokenHash))) {
            return {
              kind: "agent",
              agent: {
                id: agent.id,
                name: agent.name,
                trustTier: agent.trustTier,
                allowedScopes: parseStringArray(agent.allowedScopes),
              },
            };
          }
        }
        // A malformed/unknown agent token is unauthorized, not a user session.
        throw new Error("unauthorized");
      }
    }
  }
  const secret = c.env.SESSION_SECRET;
  if (secret) {
    const cookie = getCookie(c, SESSION_COOKIE);
    const payload = cookie ? await verifySessionCookie(cookie, secret) : null;
    let userRow = false;
    if (payload) {
      const [row] = await authRepository(c.env).findUserById(payload.uid);
      userRow = !!row;
      if (row) {
        return {
          kind: "user",
          user: { id: row.id, email: row.email, handle: row.handle, createdAt: row.createdAt },
        };
      }
    }
    console.warn(
      JSON.stringify({
        dbg: "auth",
        cookie: cookie ? cookie.slice(0, 24) : null,
        hmacOk: !!payload,
        userRow,
        path: c.req.path,
      }),
    );
  } else {
    console.warn(JSON.stringify({ dbg: "auth", noSecret: true, path: c.req.path }));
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