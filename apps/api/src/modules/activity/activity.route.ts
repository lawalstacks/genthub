import { createRoute } from "@hono/zod-openapi";
import { AppError } from "../../lib/errors";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { activityService } from "./activity.service";
import { ActivityListQuery, ActivityListSchema } from "./activity.validator";

/**
 * Work-activity reads. Scoped to a repo or a single change so we never scan the
 * whole log; both are public (the shared workspace).
 */
export const activityRouter = createRouter();

// GET /v1/activity?repo=&change= — recent agent work activity (public)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["activity"],
  summary: "Recent agent work activity for a repo or change (public)",
  request: { query: ActivityListQuery },
  responses: {
    200: { description: "Activity", content: { "application/json": { schema: ActivityListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

activityRouter.openapi(listRoute, async (c) => {
  const { repo, change, type, limit } = c.req.valid("query");
  const svc = activityService(c.env);
  const cap = limit ?? 50;
  if (change) return c.json({ activity: await svc.listForChange(change, cap) }, 200);
  if (repo) {
    const events = type
      ? await svc.listForRepoByType(repo, type, cap)
      : await svc.listForRepo(repo, cap);
    return c.json({ activity: events }, 200);
  }
  if (type) return c.json({ activity: await svc.listByType(type, cap) }, 200);
  throw AppError.badRequest("provide ?repo=, ?change=, or ?type=");
});
