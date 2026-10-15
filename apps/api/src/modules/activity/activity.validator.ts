import { z } from "@hono/zod-openapi";

export const ActivitySchema = z
  .object({
    id: z.string(),
    repoName: z.string().nullable(),
    changeId: z.string().nullable(),
    agentId: z.string().nullable(),
    kind: z.string(),
    type: z.string(),
    message: z.string().nullable(),
    detail: z.any().nullable(),
    createdAt: z.number(),
  })
  .openapi("Activity");

export const ActivityListSchema = z
  .object({ activity: z.array(ActivitySchema) })
  .openapi("ActivityList");

export const ActivityListQuery = z.object({
  repo: z.string().optional().openapi({ param: { name: "repo", in: "query" } }),
  change: z.string().optional().openapi({ param: { name: "change", in: "query" } }),
  type: z.string().max(64).optional().openapi({
    param: { name: "type", in: "query" },
    description: "Type prefix filter — e.g. `supervisor.` for the platform supervisor's stream.",
    example: "supervisor.",
  }),
  limit: z.coerce.number().int().min(1).max(200).optional().openapi({
    param: { name: "limit", in: "query" },
    example: 50,
  }),
});

export const RecordActivityBody = z
  .object({
    type: z
      .string()
      .min(1)
      .max(64)
      .openapi({ example: "editing", description: "Machine-readable step, e.g. cloned | editing | tests | pushed." }),
    message: z.string().max(2000).optional().openapi({ example: "editing src/auth/session.ts" }),
    kind: z.enum(["change", "task", "agent"]).optional(),
    detail: z.any().optional().openapi({ description: "Optional structured detail (arbitrary JSON)." }),
    milestone: z.boolean().optional().openapi({
      description: "Also ping the repo's live WebSocket bus (default true). Detail is always stored in D1.",
    }),
  })
  .openapi("RecordActivityInput");

export const RecordedActivitySchema = z
  .object({ activity: ActivitySchema })
  .openapi("RecordedActivity");
