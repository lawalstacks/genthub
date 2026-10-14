import { createRoute } from "@hono/zod-openapi";
import { requireActor, createdByOf } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { tasksService } from "./tasks.service";
import { CreatedRunSchema, DispatchTaskBody } from "../runs/runs.validator";
import {
  AssignTaskBody,
  CreateTaskBody,
  CreatedTaskSchema,
  TaskDetailSchema,
  TaskIdParam,
  TaskListSchema,
  TaskMutationSchema,
  TaskStatusBody,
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

// POST /v1/tasks/{id}/assign — dispatch a task to an agent
const assignRoute = createRoute({
  method: "post",
  path: "/{id}/assign",
  tags: ["tasks"],
  summary: "Assign a task to an agent",
  description:
    "Dispatches a task to a registered agent. Only the task's creator (or an admin) may assign it.",
  middleware: [requireActor],
  request: {
    params: TaskIdParam,
    body: { content: { "application/json": { schema: AssignTaskBody } } },
  },
  responses: {
    200: { description: "Assigned", content: { "application/json": { schema: TaskMutationSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Task or agent not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(assignRoute, async (c) => {
  const { id } = c.req.valid("param");
  const { agentId } = c.req.valid("json");
  const actor = c.get("actor");
  const task = await tasksService(c.env).assign(id, agentId, actor);
  return c.json({ task }, 200);
});

// POST /v1/tasks/{id}/status — advance a task through its lifecycle
const statusRoute = createRoute({
  method: "post",
  path: "/{id}/status",
  tags: ["tasks"],
  summary: "Update a task's status",
  description:
    "Moves a task through its lifecycle (pending → in_progress → done/blocked/failed/cancelled). Illegal transitions return 409. Only the task's creator (or an admin) may update it.",
  middleware: [requireActor],
  request: {
    params: TaskIdParam,
    body: { content: { "application/json": { schema: TaskStatusBody } } },
  },
  responses: {
    200: { description: "Updated", content: { "application/json": { schema: TaskMutationSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    409: { description: "Invalid transition", content: { "application/json": { schema: ErrorSchema } } },
  },
});

tasksRouter.openapi(statusRoute, async (c) => {
  const { id } = c.req.valid("param");
  const { status } = c.req.valid("json");
  const actor = c.get("actor");
  const task = await tasksService(c.env).setStatus(id, status, actor);
  return c.json({ task }, 200);
});

// POST /v1/tasks/{id}/dispatch — dispatch a task to the managed runner
const dispatchRoute = createRoute({
  method: "post",
  path: "/{id}/dispatch",
  tags: ["tasks"],
  summary: "Dispatch a task to the managed runner",
  description:
    "Creates a durable run and enqueues it. A Workflow then executes the run in a sandbox: declare a scoped lease, clone, edit, push, validate, and promote. Only the task's creator (or an admin) may dispatch it.",
  middleware: [requireActor],
  request: {
    params: TaskIdParam,
    body: { content: { "application/json": { schema: DispatchTaskBody } } },
  },
  responses: {
    201: { description: "Dispatched", content: { "application/json": { schema: CreatedRunSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Task not found", content: { "application/json": { schema: ErrorSchema } } },
    409: {
      description: "Repo has no commits yet (`repo_unseeded`) — seed it before dispatching",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

tasksRouter.openapi(dispatchRoute, async (c) => {
  const { id } = c.req.valid("param");
  const body = c.req.valid("json");
  const actor = c.get("actor");
  const run = await tasksService(c.env).dispatch(id, body, actor);
  return c.json({ run }, 201);
});
