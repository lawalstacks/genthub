import { agentsRepository } from "./agents.repository";
import type { CreateAgentInput } from "./agents.types";
import { requireOwnership, createdByOf, type Actor } from "../../lib/actor";
import { mintAgentToken } from "../../lib/agent-auth";
import { AppError } from "../../lib/errors";

/** Agent row shape as exposed to clients — never includes the token hash. */
export interface PublicAgent {
  id: string;
  name: string;
  trustTier: number;
  /** Non-secret display label for a configured credential, or null. */
  tokenPrefix: string | null;
  createdAt: number;
}

type AgentRow = {
  id: string;
  name: string;
  trustTier: number;
  tokenHash: string | null;
  tokenPrefix: string | null;
  createdAt: number;
};

function publicAgent(row: AgentRow): PublicAgent {
  return {
    id: row.id,
    name: row.name,
    trustTier: row.trustTier,
    tokenPrefix: row.tokenPrefix,
    createdAt: row.createdAt,
  };
}

/** Agents service — the agent registry. */
export function agentsService(env: Env) {
  const repo = agentsRepository(env);
  return {
    async list(limit?: number): Promise<PublicAgent[]> {
      const rows = await repo.list(limit ?? 100);
      return rows.map(publicAgent);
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
      const [registered] = await repo.register({
        id,
        name: input.name,
        trustTier: input.trustTier ?? 0,
        createdBy: createdByOf(actor) ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
      });

      if (existing?.tokenHash) {
        return { agent: publicAgent(registered) };
      }
      return mintFor(registered);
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
      const { agent, token, prefix } = await mintFor(existing);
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
    return { agent: publicAgent(updated), token: minted.token, prefix: minted.prefix };
  }
}
