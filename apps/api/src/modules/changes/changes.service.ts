import type { Intent, Scope } from "@genthub/contracts";
import { canonicalScope, scopesOverlap } from "@genthub/core";
import { AppError } from "../../lib/errors";
import { coordinatorFor } from "../coordinator/coordinator.client";
import type { DeclareChangeInput } from "./changes.types";
import { changesRepository } from "./changes.repository";
import { requireOwnership, type Actor } from "../../lib/actor";

/**
 * Changes service — the coupling of the D1 registry with the per-repo
 * coordinator. Declaring a change registers it, then asks the coordinator for
 * an atomic scoped lease. Denied leases stay `declared` and surface the holders.
 */
export function changesService(env: Env) {
  const repo = changesRepository(env);

  return {
    async declare(input: DeclareChangeInput, createdBy?: string) {
      const [task] = await repo.findTask(input.taskId);
      if (!task) throw AppError.notFound("task not found");

      const canonical = canonicalScope(input.scope);
      const id = crypto.randomUUID();
      const now = Date.now();

      await repo.insert({
        id,
        taskId: input.taskId,
        agentId: input.agentId,
        repoName: input.repoName,
        branch: input.branch ?? "main",
        intent: input.intent,
        scope: JSON.stringify(canonical),
        status: "declared",
        createdBy: createdBy ?? null,
        createdAt: now,
      });

      const intent: Intent = {
        changeId: id,
        agentId: input.agentId,
        taskId: input.taskId,
        scope: canonical,
        text: input.intent,
        ttlMs: input.ttlMs ?? 60_000,
      };
      const outcome = await coordinatorFor(env, input.repoName).grantIntent(
        intent,
        input.repoName,
      );

      if (!outcome.allowed) {
        return {
          leased: false as const,
          change: { id, status: "declared", scope: canonical },
          holders: outcome.holders,
          reason: outcome.reason,
          retryAfter: outcome.retryAfter,
        };
      }

      await repo.setStatus(id, "leased");
      return {
        leased: true as const,
        change: { id, status: "leased", scope: canonical },
        lease: outcome.lease!,
      };
    },

    async list(filters: { repo?: string; status?: string; limit?: number }) {
      const rows = await repo.list(filters);
      return {
        changes: rows.map((row) => ({ ...row, scope: JSON.parse(row.scope) as Scope })),
      };
    },

    async detail(id: string) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      return { change: { ...change, scope: JSON.parse(change.scope) as Scope } };
    },

    async release(id: string, actor?: Actor) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);
      const released = await coordinatorFor(env, change.repoName).release(id);
      if (released) await repo.setStatus(id, "abandoned");
      return { changeId: id, released };
    },

    checkOverlap(a: Scope, b: Scope): boolean {
      return scopesOverlap(a, b);
    },
  };
}
