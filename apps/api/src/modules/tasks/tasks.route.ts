import { createRoute } from "@hono/zod-openapi";
import { requireActor, createdByOf } from "../../lib/actor";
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

// GET /v1/tasks — list tasks (newest first). Public.
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["tasks"],
  summary: "List tasks (newest first) (public)",
  responses: {
    200: { description: "Tasks", content: { "application/json": { schema: TaskListSchema } } },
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
  description:
    "Open playground: any signed-in user can create tasks. The actor's identity is stamped as the creator. A legacy admin token still works as a break-glass fallback for automation.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: CreateTaskBody } } } },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: CreatedTaskSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(createTaskRoute, async (c) => {
  const body = c.req.valid("json");
  const actor = c.get("actor");
  const task = await tasksService(c.env).create(body, createdByOf(actor));
  return c.json({ task }, 201);
});

// GET /v1/tasks/{id} — task detail + its changes (public)
const detailRoute = createRoute({
  method: "get",
  path: "/{id}",
  tags: ["tasks"],
  summary: "Task detail with its changes (public)",
  request: { params: TaskIdParam },
  responses: {
    200: { description: "Task", content: { "application/json": { schema: TaskDetailSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(detailRoute, async (c) => {
  const { id } = c.req.valid("param");
  const detail = await tasksService(c.env).detail(id);
  return c.json(detail, 200);
});
