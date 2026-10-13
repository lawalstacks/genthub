import { createRoute } from "@hono/zod-openapi";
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

// GET /v1/leases?repo=<name> — active leases + counters for a repo (public)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["leases"],
  summary: "Active leases + counters for a repo (public)",
  request: { query: LeaseQuerySchema },
  responses: {
    200: { description: "Leases", content: { "application/json": { schema: LeaseListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

leasesRouter.openapi(listRoute, async (c) => {
  const { repo } = c.req.valid("query");
  return c.json(await leasesService(c.env).list(repo), 200);
});

// GET /v1/leases/events?repo=<name>&limit=50 — recent coordination events (public)
const eventsRoute = createRoute({
  method: "get",
  path: "/events",
  tags: ["leases"],
  summary: "Recent coordination events for a repo (public)",
  request: { query: LeaseEventsQuerySchema },
  responses: {
    200: { description: "Events", content: { "application/json": { schema: LeaseEventsSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

leasesRouter.openapi(eventsRoute, async (c) => {
  const { repo, limit } = c.req.valid("query");
  return c.json(await leasesService(c.env).events(repo, limit ?? 50), 200);
});

// GET /v1/leases/stream?repo=<name>&since=<seq> — the live event feed (public).
//
// Transport-negotiated: the coordinator Durable Object answers a
// `Upgrade: websocket` request with a hibernatable WebSocket, and anything else
// with Server-Sent Events. Either way the dashboard is pushed to (never polls);
// WebSockets are preferred because the object can hibernate while they're open.
// Not part of the OpenAPI document (EventSource/WS can't be described by it).
leasesRouter.get("/stream", async (c) => {
  const repo = c.req.query("repo");
  if (!repo) return c.json({ error: "repo query parameter is required" }, 400);
  return leasesService(c.env).stream(repo, c.req.raw);
});
