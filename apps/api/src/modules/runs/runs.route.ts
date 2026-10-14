import { createRoute } from "@hono/zod-openapi";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { AppError } from "../../lib/errors";
import { runsService } from "./runs.service";
import {
  RunDetailSchema,
  RunIdParam,
  RunListQuery,
  RunListSchema,
} from "./runs.validator";

/**
 * Managed-run reads. A run is one dispatch of a task to a runner; these endpoints
 * expose the ledger the console renders. Both are public (the shared workspace).
 */
export const runsRouter = createRouter();

// GET /v1/runs — recent managed runs (optionally filtered by task) (public)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["runs"],
  summary: "Recent managed runs, optionally filtered by task (public)",
  request: { query: RunListQuery },
  responses: {
    200: { description: "Runs", content: { "application/json": { schema: RunListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

runsRouter.openapi(listRoute, async (c) => {
  const { taskId, limit } = c.req.valid("query");
  const svc = runsService(c.env);
  const runs = taskId ? await svc.listByTask(taskId) : await svc.list(limit ?? 50);
  return c.json({ runs }, 200);
});

// GET /v1/runs/{id} — one run (public)
const detailRoute = createRoute({
  method: "get",
  path: "/{id}",
  tags: ["runs"],
  summary: "Managed run detail (public)",
  request: { params: RunIdParam },
  responses: {
    200: { description: "Run", content: { "application/json": { schema: RunDetailSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

runsRouter.openapi(detailRoute, async (c) => {
  const { id } = c.req.valid("param");
  const run = await runsService(c.env).get(id);
  if (!run) throw AppError.notFound("run not found");
  return c.json({ run }, 200);
});
