import { createRoute } from "@hono/zod-openapi";
import { requireAdmin } from "../../lib/auth";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { leasesService } from "./leases.service";
import {
  LeaseEventsQuerySchema,
  LeaseEventsSchema,
  LeaseListSchema,
  LeaseQuerySchema,
} from "./leases.validator";

/**
 * Coordination read-side: active leases + the event stream for a repo.
 * All queries are scoped to a repo, which selects the coordinator instance.
 */
export const leasesRouter = createRouter();

// GET /v1/leases?repo=<name> — active leases + counters for a repo
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["leases"],
  summary: "Active leases + counters for a repo",
  middleware: [requireAdmin],
  request: { query: LeaseQuerySchema },
  responses: {
    200: { description: "Leases", content: { "application/json": { schema: LeaseListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

leasesRouter.openapi(listRoute, async (c) => {
  const { repo } = c.req.valid("query");
  return c.json(await leasesService(c.env).list(repo), 200);
});

// GET /v1/leases/events?repo=<name>&limit=50 — recent coordination events
const eventsRoute = createRoute({
  method: "get",
  path: "/events",
  tags: ["leases"],
  summary: "Recent coordination events for a repo",
  middleware: [requireAdmin],
  request: { query: LeaseEventsQuerySchema },
  responses: {
    200: { description: "Events", content: { "application/json": { schema: LeaseEventsSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

leasesRouter.openapi(eventsRoute, async (c) => {
  const { repo, limit } = c.req.valid("query");
  return c.json(await leasesService(c.env).events(repo, limit ?? 50), 200);
});
