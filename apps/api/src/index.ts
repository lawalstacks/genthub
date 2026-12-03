import { OpenAPIHono } from "@hono/zod-openapi";
import { apiReference } from "@scalar/hono-api-reference";
import { VERSION } from "@genthub/core";
import { AppError } from "./lib/errors";
import type { AppBindings } from "./lib/openapi";
import { reposRouter } from "./modules/repos/repos.route";
import { tasksRouter } from "./modules/tasks/tasks.route";
import { changesRouter } from "./modules/changes/changes.route";
import { leasesRouter } from "./modules/leases/leases.route";
import { agentsRouter } from "./modules/agents/agents.route";
import { activityRouter } from "./modules/activity/activity.route";
import { notifyRouter } from "./modules/notify/notify.route";
import { questionsRouter } from "./modules/questions/questions.route";
import { cothinkRouter } from "./modules/cothink/cothink.route";
import { authRouter } from "./modules/auth/auth.route";
import { runsRouter } from "./modules/runs/runs.route";
import { runsService } from "./modules/runs/runs.service";
import { fleetRouter } from "./modules/fleet/fleet.route";
import { settingsRouter } from "./modules/settings/settings.route";
import { reviewsRouter } from "./modules/reviews/reviews.route";
import { wakesRouter } from "./modules/wakes/wakes.route";

// Durable Object class must be exported from the Worker entry for Wrangler to
// bind it. One RepoCoordinator instance per repository.
export { RepoCoordinator } from "./modules/coordinator/coordinator";
// Workflow class must be exported from the Worker entry for the RUN_WORKFLOW
// binding to resolve. One instance per managed run.
export { RunWorkflow } from "./modules/runs/run.workflow";
// Workflow class must be exported from the Worker entry for the REVIEW_WORKFLOW
// binding + the cf.artifacts.repo.pushed trigger to resolve. One instance per
// landed push.
export { ReviewWorkflow } from "./modules/changes/review.workflow";

/**
 * Genthub API — a coordination-first Git platform for concurrent agents.
 *
 * The app is assembled from independent domain modules (see src/modules/*).
 * Every module exposes an OpenAPIHono router, so mounting it here also publishes
 * its routes to the OpenAPI document rendered by Scalar at GET /v1/reference.
 */
const app = new OpenAPIHono<AppBindings>().basePath("/v1");

app.get("/health", (c) =>
  c.json({ ok: true, service: "genthub", version: VERSION, time: Date.now() }),
);

app.route("/repos", reposRouter);
app.route("/tasks", tasksRouter);
app.route("/changes", changesRouter);
app.route("/leases", leasesRouter);
app.route("/agents", agentsRouter);
app.route("/activity", activityRouter);
app.route("/notify", notifyRouter);
app.route("/questions", questionsRouter);
app.route("/cothink", cothinkRouter);
app.route("/runs", runsRouter);
app.route("/fleet", fleetRouter);
app.route("/settings", settingsRouter);
app.route("/reviews", reviewsRouter);
app.route("/wakes", wakesRouter);
app.route("/", authRouter); // /v1/session + /v1/auth/*

// OpenAPI document + Scalar API reference (the live "preview" of the API).
app.doc("/openapi.json", {
  openapi: "3.0.0",
  info: {
    title: "Genthub API",
    version: VERSION,
    description:
      "Coordination-first Git platform for concurrent agents. Declare intents, acquire atomic scoped leases, and prevent conflicts before code is written.",
  },
});

app.get(
  "/reference",
  apiReference({
    theme: "default",
    spec: { url: "/v1/openapi.json" },
  }),
);

app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => {
  if (err instanceof AppError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400);
  }
  console.error("unhandled error", err);
  return c.json({ error: "internal_error" }, 500);
});

/**
 * Queue consumer — admission for managed runs. Each message starts one durable
 * Workflow instance keyed by the run id (idempotent: a retry that finds the run
 * already started is a no-op), then acks.
 */
async function queue(
  batch: MessageBatch<{ runId: string }>,
  env: Env,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      const { runId } = message.body;
      const instance = await env.RUN_WORKFLOW.create({
        id: runId,
        params: { runId },
      });
      await runsService(env).setWorkflowId(runId, instance.id);
      message.ack();
    } catch (err) {
      console.error("run enqueue failed", err);
      message.retry();
    }
  }
}

/**
 * The Hono app is the Worker's default export. Cloudflare routes `fetch` to it
 * and queue messages to the attached `queue` handler. We attach rather than wrap
 * so `.request()` (used by the test suite) keeps working.
 */
const worker = app as typeof app & { queue: typeof queue };
worker.queue = queue;
export default worker;
