import { AppError } from "../../lib/errors";
import { type Actor, createdByOf } from "../../lib/actor";
import { reposRepository } from "../repos/repos.repository";
import { reposService } from "../repos/repos.service";
import { agentsService } from "../agents/agents.service";
import { tasksService } from "../tasks/tasks.service";
import type { z } from "@hono/zod-openapi";
import type { FleetBody } from "./fleet.validator";

type FleetInput = z.infer<typeof FleetBody>;

export interface FleetItemResult {
  goal: string;
  taskId: string;
  agentId: string;
  runId: string;
}

/**
 * Fleet service — fan-out. Turns one prompt into many concurrent runs on one
 * repo: a task, a dedicated agent identity (own credential, lane = its paths),
 * and a managed run (own workflow + sandbox) per item. Each agent touches only
 * its lane, so parallelism is the default and the coordinator arbitrates the
 * rare overlap.
 */
export function fleetService(env: Env) {
  return {
    async fanOut(input: FleetInput, actor?: Actor): Promise<{
      repo: string;
      dispatched: number;
      items: FleetItemResult[];
    }> {
      // The repo must exist in Artifacts, and it must already have a commit:
      // each run merges into the target ref. An empty repo is seeded with a
      // root commit (generic README, via the runner) instead of failing —
      // only a missing repo or a failed seed surfaces here, once, before any
      // run is created, so a bad fan-out fails atomically instead of
      // stranding N sandboxes that die at `git fetch`.
      const repo = reposRepository(env);
      const remote = await repo.info(input.repo).then(
        (info) => info.remote,
        () => null,
      );
      if (!remote) throw AppError.notFound("repo not found");
      if (!(await reposService(env).ensureSeeded(input.repo))) {
        throw AppError.conflict(
          `repo "${input.repo}" could not be readied for a fan-out (missing repo, or the runner could not seed an empty one); ensure the repo exists with at least one commit (POST /v1/repos/${input.repo}/seed)`,
          "repo_unseeded",
        );
      }

      const tasks = tasksService(env);
      const agents = agentsService(env);

      // Items are independent (they differ by goal, lane, and identity), so the
      // chains run concurrently: wall-clock stays ~one item, not N. Within an
      // item the order still matters — task → identity → assignment → run —
      // because each step stamps the id the next one needs.
      const results = await Promise.all(
        input.items.map(async (item): Promise<FleetItemResult> => {
          const task = await tasks.create(
            { goal: item.goal, baselineRepo: input.repo },
            createdByOf(actor),
          );

          // One identity per item, capped at this item's lane. The credential
          // can never declare work outside it.
          const agentId =
            item.agentId ??
            (
              await agents.register(
                {
                  id: `fleet-${task.id.slice(0, 8)}`,
                  name: item.goal.slice(0, 48),
                  trustTier: 2,
                  allowedScopes: item.paths,
                },
                actor,
              )
            ).agent.id;

          await tasks.assign(task.id, agentId, actor);
          const run = await tasks.dispatch(
            task.id,
            {
              repo: input.repo,
              agentId,
              paths: item.paths,
              intent: item.intent ?? item.goal,
              targetRef: item.targetRef,
            },
            actor,
          );

          return { goal: item.goal, taskId: task.id, agentId, runId: run.id };
        }),
      );

      return { repo: input.repo, dispatched: results.length, items: results };
    },
  };
}
