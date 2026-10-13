import { z } from "@hono/zod-openapi";
import { LeaseSchema } from "../changes/changes.validator";

/** Query for the read-side of the coordination layer (scoped to one repo). */
export const LeaseQuerySchema = z.object({
  repo: z.string().min(1).openapi({ param: { name: "repo", in: "query" }, example: "demo-repo" }),
});

export const LeaseEventsQuerySchema = z.object({
  repo: z.string().min(1).openapi({ param: { name: "repo", in: "query" } }),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .openapi({ param: { name: "limit", in: "query" }, example: 50 }),
});

export const CoordinatorStatsSchema = z
  .object({
    active: z.number(),
    granted: z.number(),
    denied: z.number(),
    expired: z.number(),
  })
  .openapi("CoordinatorStats");

export const LeaseListSchema = z
  .object({
    repo: z.string(),
    activeCount: z.number(),
    conflicted: z.number(),
    stats: CoordinatorStatsSchema,
    leases: z.array(LeaseSchema),
  })
  .openapi("LeaseList");

export const CoordinatorEventSchema = z
  .object({
    seq: z.number(),
    type: z.string(),
    changeId: z.string().nullable(),
    agentId: z.string().nullable(),
    repoName: z.string().nullable(),
    detail: z.any(),
    createdAt: z.number(),
  })
  .openapi("CoordinatorEvent");

export const LeaseEventsSchema = z
  .object({
    repo: z.string(),
    events: z.array(CoordinatorEventSchema),
  })
  .openapi("LeaseEvents");
