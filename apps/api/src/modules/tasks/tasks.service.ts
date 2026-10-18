import { AppError } from "../../lib/errors";
import { wildcardPaths } from "@genthub/core";
import { isOwner, requireOwnership, createdByOf, type Actor } from "../../lib/actor";
import { forkNameFor } from "../../lib/fork-name";
import type { CreateTaskInput } from "./tasks.types";
import { tasksRepository } from "./tasks.repository";
import { agentsService } from "../agents/agents.service";
import { coordinatorFor } from "../coordinator/coordinator.client";
import { runsService } from "../runs/runs.service";
import { reposRepository } from "../repos/repos.repository";
import { reposService } from "../repos/repos.service";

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

/**
 * Create the run's fork of the baseline, exactly once per run.
 *
 * The fork name is derived from the run id (`forkNameFor`: a readable
 * `<agent>-fork-<repo>-<run12>`, or `fork-<repo>-<run12>` when the agent is
 * not yet known), so a retried dispatch reuses the same fork instead of
 * littering the namespace. Artifacts
 * serializes concurrent forks *per source* (`FORK_IN_PROGRESS`), and a fan-out
 * forks the same baseline N times at once, so failures are retried briefly and
 * an already-existing fork counts as success either way.
 */
export async function ensureRunFork(env: Env, source: string, target: string): Promise<void> {
  const repos = reposRepository(env);
  const exists = () => repos.info(target).then(() => true, () => false);
  if (await exists()) return;

  let lastError: unknown;
  // Bounded: cap attempts (8) and per-attempt sleep (1s) so a serialized
  // fan-out on one baseline can never stack unbounded waiting into the
  // request (~6.75s worst-case sleep total).
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      await repos.fork(source, target, { defaultBranchOnly: true });
      return;
    } catch (e) {
      if (await exists()) return; // a concurrent attempt won the race
      lastError = e;
      await new Promise((resolve) => setTimeout(resolve, Math.min(1_000, 250 * (attempt + 1))));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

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
      input: {
        repo?: string;
        agentId?: string;
        paths: string[];
        intent?: string;
        targetRef?: string;
      },
      actor?: Actor,
    ) {
      const [task] = await repo.findById(id);
      requireTask(task);
      requireOwnership(actor, task.createdBy);

      const repoName = input.repo ?? task.baselineRepo;
      if (!repoName) {
        throw AppError.badRequest("task has no baseline repo; pass `repo` in the body");
      }
      if (!input.paths.length) {
        throw AppError.badRequest(
          "`paths` is required — pass [\"/\"] for an exclusive whole-repo lease (scaffold), or narrow prefixes so parallel runs don't collide",
        );
      }
      // Same teaching as declare: a glob (`*`) is not a path prefix — it would
      // be granted as a literal filename and the run's every edit would fail
      // the scope check minutes later (run 9230e234).
      const wild = wildcardPaths(input.paths);
      if (wild.length > 0) {
        throw AppError.badRequest(
          `paths may not contain wildcards (${wild.join(", ")}) — pass exact repo-relative prefixes, or ["/"] for the whole repo`,
          "invalid_scope_wildcard",
        );
      }
      // A run merges into the target ref, which requires the repo to have at
      // least one commit. Dispatch self-heals: an empty repo is seeded with a
      // root commit (generic README, via the runner) instead of failing. Only
      // if that still leaves it empty — repo absent, runner down, read-only —
      // does the failure surface here as an actionable 409 rather than a
      // `git fetch` crash inside a sandbox.
      if (!(await reposService(env).ensureSeeded(repoName))) {
        throw AppError.conflict(
          `repo "${repoName}" could not be readied for a run (missing repo, or the runner could not seed an empty one); ensure the repo exists with at least one commit (POST /v1/repos/${repoName}/seed)`,
          "repo_unseeded",
        );
      }
      // The run executes under this identity: explicit choice > assignee > fresh.
      const agentId = input.agentId ?? task.assigneeAgentId ?? undefined;
      if (agentId) {
        const agent = await agentsService(env).get(agentId);
        if (!agent) throw AppError.notFound("agent not found");
      }

      const run = await runsService(env).createForTask({
        taskId: id,
        repoName,
        goal: task.goal,
        agentId: agentId ?? null,
        input: {
          paths: input.paths,
          intent: input.intent,
          targetRef: input.targetRef,
        },
        createdBy: createdByOf(actor),
      });

      // Fork-per-run: the sandbox works exclusively in its own fork; only the
      // lease token writes the canonical ref at promote. The seed guard above
      // runs first, so an unseeded baseline is never forked. The name is
      // readable (`fork-<repo>-<run12>`, agent included when known) and still
      // deterministic in the run id, so retries reuse the same fork.
      const forkRepo = forkNameFor({
        repoName,
        agentId: agentId ?? null,
        runId: run.id,
      });
      try {
        await ensureRunFork(env, repoName, forkRepo);
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        await runsService(env).markFailed(run.id, `fork failed: ${detail}`);
        // A fork failure is still a run failure: record it on the bus so
        // the wake pipeline hears it exactly like any other failed run.
        await coordinatorFor(env, repoName).recordRun({
          type: "run.failed",
          repoName,
          runId: run.id,
          taskId: run.taskId,
          detail: { error: `fork failed: ${detail}`.slice(0, 400) },
        });
        throw new AppError(502, `could not fork "${repoName}": ${detail}`, "fork_failed");
      }
      await runsService(env).setForkRepo(run.id, forkRepo);

      await env.RUN_QUEUE.send({ runId: run.id });
      return { ...run, forkRepo };
    },

    /** Move a task through its lifecycle, enforcing legal transitions. */
    async setStatus(id: string, status: string, actor?: Actor) {      const [task] = await repo.findById(id);
      requireTask(task);

      // Ownership: the creator, or the agent the task is assigned to. In path B
      // an external agent picks up a task it did not create and must be able to
      // report its own progress (in_progress/done/blocked) under its identity.
      const isAssignee =
        actor?.kind === "agent" && task.assigneeAgentId === actor.agent.id;
      if (!isOwner(actor, task.createdBy) && !isAssignee) {
        requireOwnership(actor, task.createdBy);
      }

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
