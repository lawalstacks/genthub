import type { Activity } from "@genthub/contracts";
import { activityRepository } from "./activity.repository";
import { coordinatorFor } from "../coordinator/coordinator.client";

export interface RecordActivityInput {
  repoName?: string | null;
  changeId?: string | null;
  agentId?: string | null;
  kind?: string;
  type: string;
  message?: string | null;
  detail?: unknown;
  /** Also ping the repo's live bus (default true). Detail is always in D1. */
  milestone?: boolean;
}

type ActivityRow = {
  id: string;
  repoName: string | null;
  changeId: string | null;
  agentId: string | null;
  kind: string;
  type: string;
  message: string | null;
  detail: string | null;
  createdAt: number;
};

function toActivity(row: ActivityRow): Activity {
  return {
    id: row.id,
    repoName: row.repoName,
    changeId: row.changeId,
    agentId: row.agentId,
    kind: row.kind as Activity["kind"],
    type: row.type,
    message: row.message,
    detail: row.detail ? JSON.parse(row.detail) : null,
    createdAt: row.createdAt,
  };
}

/**
 * Activity service — the high-frequency layer of agent work.
 *
 * Every entry is appended to D1 (durable + queryable). Coarse milestones also
 * ping the repo's live bus so the dashboard updates instantly, without a DO
 * wake-up per fine-grained step.
 */
export function activityService(env: Env) {
  const repo = activityRepository(env);
  return {
    async record(input: RecordActivityInput): Promise<Activity> {
      const [row] = await repo.insert({
        id: crypto.randomUUID(),
        repoName: input.repoName ?? null,
        changeId: input.changeId ?? null,
        agentId: input.agentId ?? null,
        kind: input.kind ?? "change",
        type: input.type,
        message: input.message ?? null,
        detail: input.detail === undefined ? null : JSON.stringify(input.detail),
        createdAt: Date.now(),
      });

      if (input.milestone !== false && input.repoName) {
        await coordinatorFor(env, input.repoName).recordActivity({
          changeId: input.changeId ?? undefined,
          agentId: input.agentId ?? undefined,
          repoName: input.repoName,
          type: input.type,
          message: input.message ?? undefined,
        });
      }

      return toActivity(row);
    },

    async listForChange(changeId: string, limit: number): Promise<Activity[]> {
      const rows = await repo.forChange(changeId, limit);
      return rows.map(toActivity);
    },

    async listForRepo(repoName: string, limit: number): Promise<Activity[]> {
      const rows = await repo.forRepo(repoName, limit);
      return rows.map(toActivity);
    },

    /** The platform supervisor's stream (Cothink panel / genthub_list_activity). */
    async listByType(type: string, limit: number): Promise<Activity[]> {
      const rows = await repo.forType(type, limit);
      return rows.map(toActivity);
    },

    async listForRepoByType(repoName: string, type: string, limit: number): Promise<Activity[]> {
      const rows = await repo.forRepoByType(repoName, type, limit);
      return rows.map(toActivity);
    },
  };
}
