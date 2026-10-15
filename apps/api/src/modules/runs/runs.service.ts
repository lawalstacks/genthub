import { runsRepository } from "./runs.repository";

/** Input captured for a managed run. */
export interface RunInput {
  /** Scope paths the agent is allowed to touch. */
  paths: string[];
  /** Human intent; defaults to the task goal. */
  intent?: string;
  /** Target ref to merge into (defaults to `main`). */
  targetRef?: string;
}

/** One step in the runner's report. */
export interface RunStep {
  step: string;
  message?: string;
  exitCode?: number;
}

/**
 * The runner's response body (`POST /run`). Kept fully concrete/serializable so
 * it can round-trip through a Workflow step.
 */
export interface RunnerResponse {
  runId: string;
  taskId: string;
  repo: string;
  exitCode: number;
  result: {
    status?: string;
    changeId?: string;
    head?: string;
    merge?: string;
    steps?: RunStep[];
    error?: string;
  } | null;
  stderr?: string;
}

/**
 * Runs service — the durable ledger of managed runs. A run is created when a
 * task is dispatched, driven by a Workflow, and updated as the sandbox reports
 * progress.
 */
export function runsService(env: Env) {
  const repo = runsRepository(env);

  return {
    list(limit = 50) {
      return repo.list(Math.min(Math.max(limit, 1), 200));
    },

    listByTask(taskId: string) {
      return repo.listByTask(taskId);
    },

    async get(id: string) {
      const [run] = await repo.findById(id);
      return run ?? null;
    },

    /** Create a queued run for a task. */
    async createForTask(input: {
      taskId: string;
      repoName: string;
      goal: string;
      /** Identity the run executes as; null = the runner mints a per-run one. */
      agentId?: string | null;
      input: RunInput;
      createdBy?: string;
    }) {
      const [run] = await repo.insert({
        id: crypto.randomUUID(),
        taskId: input.taskId,
        repoName: input.repoName,
        agentId: input.agentId ?? null,
        status: "queued",
        workflowId: null,
        changeId: null,
        goal: input.goal,
        input: JSON.stringify(input.input),
        result: null,
        error: null,
        createdBy: input.createdBy ?? null,
        createdAt: Date.now(),
        startedAt: null,
        finishedAt: null,
      });
      return run;
    },

    setWorkflowId(id: string, workflowId: string) {
      return repo.update(id, { workflowId });
    },

    /** Record the run's fork after dispatch created it (fork-per-run). */
    setForkRepo(id: string, forkRepo: string) {
      return repo.update(id, { forkRepo });
    },

    /**
     * Audit pointer: which context snapshot the run was dispatched with
     * (SPEC §18.1). The snapshot itself lives in the coordinator DO — D1
     * stores only this id, so "what did this agent know?" stays answerable.
     */
    markContext(id: string, contextVersion: string) {
      return repo.update(id, { contextVersion });
    },

    markRunning(id: string) {
      return repo.update(id, { status: "running", startedAt: Date.now() });
    },

    /** Record the runner's outcome and map its status onto the run. */
    markFinished(id: string, response: RunnerResponse) {
      const inner = response.result?.status;
      const status = inner === "done" ? "done" : inner === "blocked" ? "blocked" : "failed";
      return repo.update(id, {
        status,
        changeId: response.result?.changeId ?? null,
        result: JSON.stringify(response),
        finishedAt: Date.now(),
      });
    },

    markFailed(id: string, error: string) {
      return repo.update(id, { status: "failed", error, finishedAt: Date.now() });
    },
  };
}
