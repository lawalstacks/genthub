import { AppError } from "../../lib/errors";
import { requireOwnership, createdByOf, type Actor } from "../../lib/actor";
import type { CreateTaskInput } from "./tasks.types";
import { tasksRepository } from "./tasks.repository";
import { agentsService } from "../agents/agents.service";
import { runsService } from "../runs/runs.service";

/**
 * Allowed task status transitions. Terminal states (`done`, `cancelled`) cannot
 * be reopened; `failed` can be retried by moving back to `in_progress`. A
 * request for the status a task already has is a no-op (idempotent).
 */
const TASK_TRANSITIONS: Record<string, string[]> = {
  pending: ["in_progress", "blocked", "cancelled"],
  in_progress: ["done", "blocked", "failed", "cancelled"],
  blocked: ["in_progress", "done", "failed", "cancelled"],
  failed: ["in_progress", "cancelled"],
  done: [],
  cancelled: [],
};

export const TASK_STATUSES = Object.keys(TASK_TRANSITIONS);

/** Tasks service — task lifecycle business logic. */
export function tasksService(env: Env) {
  const repo = tasksRepository(env);

  function requireTask(task: Awaited<ReturnType<typeof repo.findById>>[number] | undefined) {
    if (!task) throw AppError.notFound("task not found");
    return task;
  }

  return {
    list() {
      return repo.list();
    },

    async create(input: CreateTaskInput, createdBy?: string) {
      const now = Date.now();
      const id = crypto.randomUUID();
      await repo.insert({
        id,
        goal: input.goal,
        baselineRepo: input.baselineRepo ?? null,
        baselineCommit: input.baselineCommit ?? null,
        status: "pending",
        assigneeAgentId: null,
        createdBy: createdBy ?? null,
        createdAt: now,
      });
      return { id, goal: input.goal, status: "pending", createdAt: now };
    },

    async detail(id: string) {
      const [task] = await repo.findById(id);
      if (!task) throw AppError.notFound("task not found");
      const taskChanges = await repo.changesFor(id);
      return { task, changes: taskChanges };
    },

    /** Dispatch a task to an agent. The agent must exist in the registry. */
    async assign(id: string, agentId: string, actor?: Actor) {
      const [task] = await repo.findById(id);
      requireTask(task);
      requireOwnership(actor, task.createdBy);
      const agent = await agentsService(env).get(agentId);
      if (!agent) throw AppError.notFound("agent not found");
      const [updated] = await repo.update(id, { assigneeAgentId: agentId });
      return updated;
    },

    /**
     * Dispatch a task to the managed runner. Creates a durable run record and
     * enqueues it; the queue consumer starts the Workflow that drives the
     * sandbox. This is the entry point that turns "assigned" into "executing".
     */
    async dispatch(
      id: string,
      input: { repo?: string; paths?: string[]; intent?: string; targetRef?: string },
      actor?: Actor,
    ) {
      const [task] = await repo.findById(id);
      requireTask(task);
      requireOwnership(actor, task.createdBy);

      const repoName = input.repo ?? task.baselineRepo;
      if (!repoName) {
        throw AppError.badRequest("task has no baseline repo; pass `repo` in the body");
      }
      // Whole-repo scope by default; callers should narrow it when they can.
      const paths = input.paths?.length ? input.paths : ["/"];

      const run = await runsService(env).createForTask({
        taskId: id,
        repoName,
        goal: task.goal,
        input: { paths, intent: input.intent, targetRef: input.targetRef },
        createdBy: createdByOf(actor),
      });
      await env.RUN_QUEUE.send({ runId: run.id });
      return run;
    },

    /** Move a task through its lifecycle, enforcing legal transitions. */
    async setStatus(id: string, status: string, actor?: Actor) {      const [task] = await repo.findById(id);
      requireTask(task);
      requireOwnership(actor, task.createdBy);

      const allowed = TASK_TRANSITIONS[task.status];
      if (!allowed) throw AppError.badRequest(`unknown current status: ${task.status}`);
      if (status === task.status) return task;
      if (!TASK_STATUSES.includes(status)) {
        throw AppError.badRequest(`unknown status: ${status}`);
      }
      if (!allowed.includes(status)) {
        throw AppError.conflict(
          `cannot move task from ${task.status} to ${status}`,
          "invalid_transition",
        );
      }
      const [updated] = await repo.update(id, { status });
      return updated;
    },
  };
}
