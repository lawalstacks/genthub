import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { agentsService } from "./agents.service";
import {
  AgentListQuery,
  AgentListSchema,
  CreateAgentBody,
  CreatedAgentSchema,
} from "./agents.validator";

/** Agent registry. Reads are public; registration requires admin auth. */
export const agentsRouter = createRouter();

// GET /v1/agents — list known agents (public)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["agents"],
  summary: "List known agents (public)",
  request: { query: AgentListQuery },
  responses: {
    200: { description: "Agents", content: { "application/json": { schema: AgentListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

agentsRouter.openapi(listRoute, async (c) => {
  const { limit } = c.req.valid("query");
  return c.json({ agents: await agentsService(c.env).list(limit) }, 200);
});

// POST /v1/agents — register (or refresh) an agent identity
const registerRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["agents"],
  summary: "Register (or refresh) an agent identity",
  description:
    "Open playground: any signed-in user can register agents. Idempotent by id: registers a new agent or refreshes its name/trust tier. A legacy admin token still works as a break-glass fallback.",
  middleware: [requireActor],
  request: { body: { content: { "application/json": { schema: CreateAgentBody } } } },
  responses: {
    201: { description: "Registered", content: { "application/json": { schema: CreatedAgentSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
  },
});

agentsRouter.openapi(registerRoute, async (c) => {
  const body = c.req.valid("json");
  const actor = c.get("actor");
  const agent = await agentsService(c.env).register(body, actor);
  return c.json({ agent }, 201);
});
