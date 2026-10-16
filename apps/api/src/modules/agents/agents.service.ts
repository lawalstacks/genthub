import { count, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { agentsRepository } from "./agents.repository";
import type { CreateAgentInput } from "./agents.types";
import { requireOwnership, createdByOf, type Actor } from "../../lib/actor";
import { mintAgentToken } from "../../lib/agent-auth";
import { parseStringArray } from "../../lib/json";
import { AppError } from "../../lib/errors";
import { runs, repositories } from "../../db/schema";
import { coordinatorFor } from "../coordinator/coordinator.client";

/** Agent row shape as exposed to clients — never includes the token hash. */
export interface PublicAgent {
  id: string;
  name: string;
  trustTier: number;
  /** Path prefixes this agent may declare work in. Empty = whole repo. */
  allowedScopes: string[];
  /** Non-secret display label for a configured credential, or null. */
  tokenPrefix: string | null;
  createdAt: number;
}

/** A roster row: identity plus live busyness (list only — derived, not stored). */
export interface AgentBusy extends PublicAgent {
  /** Active leases this agent holds across repos right now. */
  activeLeases: number;
  /** In-flight runs (queued/running/blocked) attributed to this agent. */
  activeRuns: number;
}

type AgentRow = {
  id: string;
  name: string;
  trustTier: number;
  allowedScopes: string | null;
  tokenHash: string | null;
  tokenPrefix: string | null;
  createdAt: number;
};

function publicAgent(row: AgentRow): PublicAgent {
  return {
    id: row.id,
    name: row.name,
    trustTier: row.trustTier,
    allowedScopes: parseStringArray(row.allowedScopes),
    tokenPrefix: row.tokenPrefix,
    createdAt: row.createdAt,
  };
}

/**
 * Live busyness for the roster, derived from the ledger — never stored, so it
 * cannot go stale. Both reads aggregate over ACTIVE rows only, so cost tracks
 * live work, not roster size: a thousand idle agents add zero rows.
 *
 * Leases live in each repo's coordinator DO, so that side fans out per REPO
 * (tens, ever) — not per agent (hundreds or thousands). The D1 mirror lists
 * the canonical repos, and a repo that fails to answer contributes nothing:
 * busyness is advisory — the lease gate still denies overlap at declare time.
 */
async function busyLeases(env: Env): Promise<Map<string, number>> {
  const db = drizzle(env.DB);
  const rows = await db
    .select({ name: repositories.name })
    .from(repositories)
    .limit(500);
  const perRepo = await Promise.all(
    rows.map((r) => coordinatorFor(env, r.name).listActive().catch(() => [])),
  );
  const counts = new Map<string, number>();
  for (const active of perRepo) {
    for (const lease of active) {
      counts.set(lease.agentId, (counts.get(lease.agentId) ?? 0) + 1);
    }
  }
  return counts;
}

/** One group-by over in-flight runs (idx_runs_status keeps it tiny). */
async function busyRuns(env: Env): Promise<Map<string, number>> {
  const db = drizzle(env.DB);
  const rows = await db
    .select({ agentId: runs.agentId, n: count() })
    .from(runs)
    .where(inArray(runs.status, ["queued", "running", "blocked"]))
    .groupBy(runs.agentId);
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (r.agentId) counts.set(r.agentId, (counts.get(r.agentId) ?? 0) + r.n);
  }
  return counts;
}

/** Agents service — the agent registry. */
export function agentsService(env: Env) {
  const repo = agentsRepository(env);
  return {
    async list(limit?: number): Promise<AgentBusy[]> {
      const agents = (await repo.list(limit ?? 100)).map(publicAgent);
      const [leases, runsByAgent] = await Promise.all([busyLeases(env), busyRuns(env)]);
      return agents.map((agent) => ({
        ...agent,
        activeLeases: leases.get(agent.id) ?? 0,
        activeRuns: runsByAgent.get(agent.id) ?? 0,
      }));
    },

    async get(id: string): Promise<PublicAgent | null> {
      const [row] = await repo.findById(id);
      return row ? publicAgent(row) : null;
    },

    /** Register (or refresh) an agent. Idempotent by id — but only the owner
     *  (or admin) may refresh an existing agent; workspace-seeded agents are
     *  protected from takeover by arbitrary users.
     *
     *  A credential is minted the first time an agent has none (and returned
     *  once); re-registering an existing agent never rotates its token. */
    async register(
      input: CreateAgentInput,
      actor?: Actor,
    ): Promise<{ agent: PublicAgent; token?: string }> {
      const id = input.id ?? crypto.randomUUID();
      const [existing] = await repo.findById(id);
      if (existing) requireOwnership(actor, existing.createdBy);

      // Mint-agent tier ceiling: an agent identity can never mint an
      // identity more trusted than itself — the soul's "never above your
      // own tier" made structural. Humans, the supervisor and admin mint
      // freely; agent actors are capped at their own tier.
      let trustTier = input.trustTier ?? 0;
      if (actor?.kind === "agent") {
        trustTier = Math.min(trustTier, actor.agent.trustTier);
      }

      const [registered] = await repo.register({
        id,
        name: input.name,
        trustTier,
        allowedScopes:
          input.allowedScopes !== undefined ? JSON.stringify(input.allowedScopes) : undefined,
        createdBy: createdByOf(actor) ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
      });

      if (existing?.tokenHash) {
        return { agent: publicAgent(registered as AgentRow) };
      }
      return mintFor(registered as AgentRow);
    },

    /** Mint or rotate an agent credential. Owner/admin only; the raw token is
     *  returned exactly once. */
    async mintToken(
      id: string,
      actor?: Actor,
    ): Promise<{ token: string; prefix: string; agent: PublicAgent }> {
      const [existing] = await repo.findById(id);
      if (!existing) throw AppError.notFound("agent not found");
      requireOwnership(actor, existing.createdBy);
      const { agent, token, prefix } = await mintFor(existing as AgentRow);
      return { token, prefix: prefix!, agent };
    },
  };

  /**
   * Mint a credential, persist only its hash + prefix, and return the raw token
   * once. Kept local so both registration and explicit rotation share it.
   */
  async function mintFor(row: AgentRow): Promise<{
    agent: PublicAgent;
    token: string;
    prefix?: string;
  }> {
    const minted = await mintAgentToken();
    const [updated] = await repo.setToken(row.id, {
      hash: minted.hash,
      prefix: minted.prefix,
      createdAt: Date.now(),
    });
    return { agent: publicAgent(updated as AgentRow), token: minted.token, prefix: minted.prefix };
  }
}
