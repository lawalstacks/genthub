import { z } from "@hono/zod-openapi";

export const FleetItemBody = z
  .object({
    goal: z.string().min(1).openapi({ example: "add /health endpoint" }),
    paths: z.array(z.string().min(1)).min(1).openapi({
      description: "Lane this agent works in; also its credential's capability ceiling.",
      example: ["src/api"],
    }),
    intent: z.string().optional(),
    agentId: z
      .string()
      .optional()
      .openapi({ description: "Run as this agent; a dedicated one is registered when omitted." }),
    targetRef: z.string().optional(),
  })
  .openapi("FleetItem");

export const FleetBody = z
  .object({
    repo: z.string().min(1).openapi({ example: "genthub-demo" }),
    items: z.array(FleetItemBody).min(1).max(16).openapi({
      description:
        "Concurrent units of work. Each gets its own agent identity, task, run, workflow, and sandbox.",
    }),
  })
  .openapi("FleetInput");

export const FleetItemResultSchema = z
  .object({
    goal: z.string(),
    taskId: z.string(),
    agentId: z.string(),
    runId: z.string(),
  })
  .openapi("FleetItemResult");

export const FleetResultSchema = z
  .object({
    repo: z.string(),
    dispatched: z.number(),
    items: z.array(FleetItemResultSchema),
  })
  .openapi("FleetResult");
