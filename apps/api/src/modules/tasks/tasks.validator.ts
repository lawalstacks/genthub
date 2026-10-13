import { z } from "@hono/zod-openapi";

export const TASK_STATUS_VALUES = [
  "pending",
  "in_progress",
  "blocked",
  "done",
  "failed",
  "cancelled",
] as const;

export const TaskSchema = z
  .object({
    id: z.string(),
    goal: z.string(),
    baselineRepo: z.string().nullable(),
    baselineCommit: z.string().nullable(),
    status: z.string(),
    assigneeAgentId: z.string().nullable(),
    createdAt: z.number(),
  })
  .openapi("Task");

export const CreateTaskBody = z
  .object({
    goal: z.string().min(1).openapi({ example: "Add rate limiting to the public API" }),
    baselineRepo: z.string().optional(),
    baselineCommit: z.string().optional(),
  })
  .openapi("CreateTaskInput");

export const TaskIdParam = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" } }),
});

export const TaskListSchema = z.object({ tasks: z.array(TaskSchema) }).openapi("TaskList");

export const CreatedTaskSchema = z
  .object({
    task: z.object({
      id: z.string(),
      goal: z.string(),
      status: z.string(),
      createdAt: z.number(),
    }),
  })
  .openapi("CreatedTask");

export const TaskDetailSchema = z
  .object({
    task: TaskSchema,
    changes: z.array(z.any()),
  })
  .openapi("TaskDetail");

export const AssignTaskBody = z
  .object({
    agentId: z.string().min(1).openapi({ example: "demo-runner" }),
  })
  .openapi("AssignTaskInput");

export const TaskStatusBody = z
  .object({
    status: z.enum(TASK_STATUS_VALUES).openapi({ example: "in_progress" }),
  })
  .openapi("TaskStatusInput");

export const TaskMutationSchema = z.object({ task: TaskSchema }).openapi("TaskMutation");
