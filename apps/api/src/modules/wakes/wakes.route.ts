import { createRoute, z } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { coordinatorFor } from "../coordinator/coordinator.client";

/**
 * One-shot bootstrap for the wake pipeline (admin only).
 *
 * The event pipeline arms deadlines in the same transaction as each fact,
 * so it only sees facts born after it shipped. This endpoint arms the same
 * ladders for facts that already exist (a pre-pipeline pending review, a
 * validated change nobody landed, a blocked task with no live run): scan
 * once, arm once, never again. It is a migration tool run by a human —
 * not a sweep, not a cron, and the platform never calls it itself.
 */
export const wakesRouter = createRouter();

const BootstrapSchema = z.object({
  reviewAging: z.number().openapi({ description: "Pending reviews given an aging ladder" }),
  changeUnpromoted: z.number().openapi({ description: "Validated changes given a promote ladder" }),
  taskStalled: z.number().openapi({ description: "Stuck tasks given a stall ladder" }),
});

const bootstrapRoute = createRoute({
  method: "post",
  path: "/bootstrap",
  tags: ["wakes"],
  summary: "Arm deadlines for facts that predate the wake pipeline",
  description:
    "Admin only, idempotent (re-arming coalesces to the earliest due date): pending reviews get review_aging, validated un-landed changes get change_unpromoted, blocked/failed tasks without a live run get task_stalled — each due in one minute so the ladders start immediately.",
  middleware: [requireActor],
  responses: {
    200: { description: "Armed", content: { "application/json": { schema: BootstrapSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — admin only", content: { "application/json": { schema: ErrorSchema } } },
  },
});

wakesRouter.openapi(bootstrapRoute, async (c) => {
  const actor = c.get("actor");
  if (actor.kind !== "admin") {
    throw new AppError(403, "only an admin can bootstrap the wake pipeline", "admin_only");
  }
  const env = c.env;
  const now = Date.now();
  const dueAt = now + 60_000;
  const armed = { reviewAging: 0, changeUnpromoted: 0, taskStalled: 0 };

  const pending = await env.DB.prepare(
    `SELECT DISTINCT change_id, repo_name FROM review_requests
     WHERE status = 'pending' AND created_at < ? LIMIT 200`,
  )
    .bind(now - 10 * 60_000)
    .all<{ change_id: string; repo_name: string }>();
  for (const row of pending.results ?? []) {
    await coordinatorFor(env, row.repo_name).armDeadline({
      kind: "review_aging",
      entityKey: row.change_id,
      repoName: row.repo_name,
      detail: { changeId: row.change_id, cause: "bootstrap" },
      dueAt,
    });
    armed.reviewAging++;
  }

  const validated = await env.DB.prepare(
    `SELECT id, repo_name FROM changes
     WHERE status = 'validated' AND created_at < ? LIMIT 200`,
  )
    .bind(now - 20 * 60_000)
    .all<{ id: string; repo_name: string }>();
  for (const row of validated.results ?? []) {
    await coordinatorFor(env, row.repo_name).armDeadline({
      kind: "change_unpromoted",
      entityKey: row.id,
      repoName: row.repo_name,
      detail: { changeId: row.id, cause: "bootstrap_validated" },
      dueAt,
    });
    armed.changeUnpromoted++;
  }

  const stuck = await env.DB.prepare(
    `SELECT t.id, t.baseline_repo FROM tasks t
     WHERE t.status IN ('blocked','failed')
       AND NOT EXISTS (
         SELECT 1 FROM runs r WHERE r.task_id = t.id AND r.status IN ('queued','running')
       )
     LIMIT 200`,
  ).all<{ id: string; baseline_repo: string | null }>();
  for (const row of stuck.results ?? []) {
    if (!row.baseline_repo) continue;
    await coordinatorFor(env, row.baseline_repo).armDeadline({
      kind: "task_stalled",
      entityKey: row.id,
      repoName: row.baseline_repo,
      detail: { taskId: row.id, cause: "bootstrap" },
      dueAt,
    });
    armed.taskStalled++;
  }

  return c.json(armed, 200);
});
