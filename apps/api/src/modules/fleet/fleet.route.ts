import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { fleetService } from "./fleet.service";
import { FleetBody, FleetResultSchema } from "./fleet.validator";

/**
 * Fan-out: one prompt → many concurrent agents on one repo. Each item gets a
 * dedicated agent identity (own credential, lane-bounded), task, run, workflow,
 * and sandbox, so parallelism is the default and overlap is the coordinator's
 * call — never a wasted edit.
 */
export const fleetRouter = createRouter();

const route = createRoute({
  method: "post",
  path: "/",
  tags: ["fleet"],
  summary: "Fan out a repo into many concurrent agent runs",
  description:
    "Creates one task, one dedicated agent identity (own credential; capability-capped at the item's `paths`), and one managed run (own workflow + sandbox) per item. Disjoint lanes run in parallel; overlapping scope is arbitrated by the coordinator.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: FleetBody } } } },
  responses: {
    201: {
      description: "Dispatched",
      content: { "application/json": { schema: FleetResultSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Repo not found", content: { "application/json": { schema: ErrorSchema } } },
    409: {
      description: "Repo has no commits yet (`repo_unseeded`) — seed it before fanning out",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

fleetRouter.openapi(route, async (c) => {
  const body = c.req.valid("json");
  const result = await fleetService(c.env).fanOut(body, c.get("actor"));
  return c.json(result, 201);
});
