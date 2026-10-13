import { agentsRepository } from "./agents.repository";
import type { CreateAgentInput } from "./agents.types";

/** Agents service — the agent registry. */
export function agentsService(env: Env) {
  const repo = agentsRepository(env);
  return {
    list(limit?: number) {
      return repo.list(limit ?? 100);
    },

    /** Register (or refresh) an agent. Idempotent by id. */
    async register(input: CreateAgentInput) {
      const [agent] = await repo.register({
        id: input.id ?? crypto.randomUUID(),
        name: input.name,
        trustTier: input.trustTier ?? 0,
        createdAt: Date.now(),
      });
      return agent;
    },
  };
}
