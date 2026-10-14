import { z } from "@hono/zod-openapi";

export const RunSchema = z
  .object({
    id: z.string(),
    taskId: z.string(),
    repoName: z.string(),
    agentId: z.string().nullable().optional(),
    status: z.string(),
    workflowId: z.string().nullable().optional(),
    changeId: z.string().nullable().optional(),
    goal: z.string(),
    result: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    createdAt: z.number(),
    startedAt: z.number().nullable().optional(),
    finishedAt: z.number().nullable().optional(),
  })
  .openapi("Run");

export const RunListSchema = z.object({ runs: z.array(RunSchema) }).openapi("RunList");

export const CreatedRunSchema = z.object({ run: RunSchema }).openapi("CreatedRun");

export const RunDetailSchema = z.object({ run: RunSchema }).openapi("RunDetail");

export const RunIdParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
});

export const RunListQuery = z.object({
  taskId: z.string().optional().openapi({ param: { name: "taskId", in: "query" } }),
  limit: z.coerce.number().int().min(1).max(200).optional().openapi({
    param: { name: "limit", in: "query" },
    example: 50,
  }),
});

/** Body for dispatching a task to the managed runner. */
export const DispatchTaskBody = z
  .object({
    repo: z.string().optional().openapi({ description: "Defaults to the task baseline repo." }),
    paths: z
      .array(z.string())
      .optional()
      .openapi({ description: "Scope paths; defaults to the whole repo root." }),
    intent: z.string().optional().openapi({ description: "Defaults to the task goal." }),
    targetRef: z.string().optional().openapi({ description: "Defaults to main." }),
  })
  .openapi("DispatchTaskInput");
