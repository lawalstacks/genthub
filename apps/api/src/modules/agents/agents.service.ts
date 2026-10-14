import { agentsRepository } from "./agents.repository";
import type { CreateAgentInput } from "./agents.types";
import { requireOwnership, createdByOf, type Actor } from "../../lib/actor";

/** Agents service — the agent registry. */
export function agentsService(env: Env) {
  const repo = agentsRepository(env);
  return {
    list(limit?: number) {
      return repo.list(limit ?? 100);
    },

    /** Register (or refresh) an agent. Idempotent by id — but only the owner
     *  (or admin) may refresh an existing agent; workspace-seeded agents are
     *  protected from takeover by arbitrary users. */
    async register(input: CreateAgentInput, actor?: Actor) {
      const id = input.id ?? crypto.randomUUID();
      const [existing] = await repo.findById(id);
      if (existing) requireOwnership(actor, existing.createdBy);
      const [agent] = await repo.register({
        id,
        name: input.name,
        trustTier: input.trustTier ?? 0,
        createdBy: createdByOf(actor) ?? null,
        createdAt: existing?.createdAt ?? Date.now(),
      });
      return agent;
    },
  };
}
