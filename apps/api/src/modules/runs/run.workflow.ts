import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { coordinatorFor } from "../coordinator/coordinator.client";
import { tasksRepository } from "../tasks/tasks.repository";
import { settingsService } from "../settings/settings.service";
import type { RunModelConfig } from "../settings/settings.validator";
import { composeDispatch, type Sibling } from "./dispatch-context";
import { runsService, type RunInput, type RunnerResponse } from "./runs.service";

export interface RunParams {
  runId: string;
}

/**
 * The POST /run request body, built from a persisted run. Exported so the
 * agent-identity plumbing (declared `agentId` → runner credential) is covered by
 * a unit test instead of only by a live sandbox run.
 */
export function buildRunnerRequest(
  run: {
    repoName: string;
    taskId: string;
    goal: string;
    agentId: string | null;
    forkRepo?: string | null;
  },
  input: RunInput,
  model?: RunModelConfig,
  dispatch?: { context: string; siblings: Sibling[] },
): {
  repo: string;
  fork?: string;
  goal: string;
  taskId: string;
  agentId?: string;
  paths: string[];
  intent: string;
  targetRef: string;
  model?: RunModelConfig;
  /** Shared batch context — coordinator DO memory snapshot (SPEC §18.1). */
  context?: string;
  /** Other lanes in this repo (ledger facts) — never do their work. */
  siblings?: Sibling[];
} {
  return {
    repo: run.repoName,
    // The run's own fork: the sandbox clones and pushes here, never to the
    // canonical repo. Absent for runs dispatched before fork-per-run.
    fork: run.forkRepo ?? undefined,
    goal: run.goal,
    taskId: run.taskId,
    agentId: run.agentId ?? undefined,
    paths: input.paths,
    intent: input.intent ?? run.goal,
    targetRef: input.targetRef ?? "main",
    // The model instruction resolved from platform settings for THIS run —
    // the runner makes no provider choices of its own.
    model,
    // P1 unit 3: the dispatch snapshot (same context for everyone).
    context: dispatch?.context,
    siblings: dispatch?.siblings,
  };
}

/**
 * RunWorkflow — the durable state machine for one managed run.
 *
 * Queue admission (see the queue consumer in the Worker entry) hands us a
 * `runId`; each step is retried and recorded, so a transient sandbox or network
 * failure does not lose the run. Progress rides the repo's live bus as `run.*`
 * events so the console streams it in real time.
 */
export class RunWorkflow extends WorkflowEntrypoint<Env, RunParams> {
  async run(event: Readonly<WorkflowEvent<RunParams>>, step: WorkflowStep) {
    const { runId } = event.payload;
    const runs = runsService(this.env);
    const tasks = tasksRepository(this.env);

    const run = await step.do("load", async () => {
      const row = await runs.get(runId);
      if (!row) throw new Error(`run ${runId} not found`);
      return row;
    });
    const input = (run.input ? JSON.parse(run.input) : { paths: [] }) as RunInput;

    await step.do("start", async () => {
      await runs.markRunning(runId);
      await tasks.update(run.taskId, { status: "in_progress" });
      await coordinatorFor(this.env, run.repoName).recordRun({
        type: "run.started",
        repoName: run.repoName,
        runId,
        taskId: run.taskId,
        detail: { goal: run.goal, paths: input.paths },
      });
    });

    try {
      // P1 unit 3 — snapshot + audit pointer. Living context comes from the
      // coordinator DO (never D1), siblings are ledger facts; D1 records only
      // runs.contextVersion. Enrichment, not a dependency: a snapshot failure
      // is reported on the live bus and the run proceeds without it.
      const dispatch = await step.do(
        "context",
        async (): Promise<{ context: string; siblings: Sibling[] } | null> => {
          try {
            const snap = await composeDispatch(
              this.env,
              { runId, repoName: run.repoName, taskId: run.taskId, goal: run.goal },
              input,
            );
            await runs.markContext(runId, snap.version);
            return { context: snap.context, siblings: snap.siblings };
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await coordinatorFor(this.env, run.repoName).recordActivity({
              repoName: run.repoName,
              type: "note",
              message: `context snapshot skipped: ${message.slice(0, 200)}`,
            });
            return null;
          }
        },
      );

      const response = (await step.do(
        "execute",
        {
          retries: { limit: 1, delay: "15 seconds", backoff: "linear" },
          timeout: "15 minutes",
        },
        async () => {
          // Resolve the model config fresh per attempt: BYOK settings can
          // change between dispatches, and the runner gets exactly what the
          // platform decided for this run.
          const model = await settingsService(this.env).modelForRun();
          const res = await fetch(`${this.env.RUNNER_URL}/run`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-genthub-runner-secret": this.env.RUNNER_SECRET ?? "",
            },
            body: JSON.stringify(buildRunnerRequest(run, input, model, dispatch ?? undefined)),
          });
          const body = (await res.json()) as RunnerResponse;
          if (!res.ok) {
            throw new Error(`runner responded ${res.status}: ${JSON.stringify(body).slice(0, 400)}`);
          }
          return body;
        },
      )) as RunnerResponse;

      await step.do("finish", async () => {
        await runs.markFinished(runId, response);
        const status = response.result?.status;
        await tasks.update(run.taskId, {
          status: status === "done" ? "done" : status === "blocked" ? "blocked" : "failed",
        });
        await coordinatorFor(this.env, run.repoName).recordRun({
          type: "run.finished",
          repoName: run.repoName,
          runId,
          taskId: run.taskId,
          detail: {
            status: status ?? "failed",
            changeId: response.result?.changeId ?? null,
            head: response.result?.head ?? null,
            merge: response.result?.merge ?? null,
          },
        });
      });

      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await step.do("fail", async () => {
        await runs.markFailed(runId, message);
        await tasks.update(run.taskId, { status: "failed" });
        await coordinatorFor(this.env, run.repoName).recordRun({
          type: "run.failed",
          repoName: run.repoName,
          runId,
          taskId: run.taskId,
          detail: { error: message.slice(0, 400) },
        });
      });
      throw error;
    }
  }
}
