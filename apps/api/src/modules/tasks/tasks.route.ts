import { createRoute } from "@hono/zod-openapi";
import { requireAdmin } from "../../lib/auth";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { tasksService } from "./tasks.service";
import {
  CreateTaskBody,
  CreatedTaskSchema,
  TaskDetailSchema,
  TaskIdParam,
  TaskListSchema,
} from "./tasks.validator";

/** Task registry over D1. */
export const tasksRouter = createRouter();

// GET /v1/tasks — list tasks (newest first)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["tasks"],
  summary: "List tasks (newest first)",
  middleware: [requireAdmin],
  responses: {
    200: { description: "Tasks", content: { "application/json": { schema: TaskListSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(listRoute, async (c) => {
  const tasks = await tasksService(c.env).list();
  return c.json({ tasks }, 200);
});

// POST /v1/tasks — create a task (a unit of work for agents)
const createTaskRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["tasks"],
  summary: "Create a task",
  middleware: [requireAdmin],
  request: { body: { content: { "application/json": { schema: CreateTaskBody } } } },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: CreatedTaskSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(createTaskRoute, async (c) => {
  const body = c.req.valid("json");
  const task = await tasksService(c.env).create(body);
  return c.json({ task }, 201);
});

// GET /v1/tasks/{id} — task detail + its changes
const detailRoute = createRoute({
  method: "get",
  path: "/{id}",
  tags: ["tasks"],
  summary: "Task detail with its changes",
  middleware: [requireAdmin],
  request: { params: TaskIdParam },
  responses: {
    200: { description: "Task", content: { "application/json": { schema: TaskDetailSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(detailRoute, async (c) => {
  const { id } = c.req.valid("param");
  const detail = await tasksService(c.env).detail(id);
  return c.json(detail, 200);
});
