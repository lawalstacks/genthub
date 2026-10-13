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
import { authRouter } from "./modules/auth/auth.route";

// Durable Object class must be exported from the Worker entry for Wrangler to
// bind it. One RepoCoordinator instance per repository.
export { RepoCoordinator } from "./modules/coordinator/coordinator";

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

export default app;
