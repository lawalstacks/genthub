import { createRoute } from "@hono/zod-openapi";
import { requireActor } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { agentsService } from "./agents.service";
import {
  AgentIdParam,
  AgentListQuery,
  AgentListSchema,
  CreateAgentBody,
  CreatedAgentSchema,
  MintedTokenSchema,
} from "./agents.validator";

/** Agent registry. Listing is public; registration is admin-scoped. */
export const agentsRouter = createRouter();

/**
 * Platform-internal identities. The supervisor is the platform's own
 * machinery, not an agent anyone can pick, dispatch, or assign work to —
 * so it is never listed, for any caller: anonymous visitor, signed-in user,
 * agent credential or admin. It acts through its ledger authority, never
 * through the roster.
 */
const INTERNAL_AGENT_IDS = new Set(["thinker"]);

// GET /v1/agents — list known agents (public; internal identities never listed)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["agents"],
  summary: "List known agents (public)",
  description:
    "The working roster, with live busyness. Platform-internal identities (the supervisor) are never listed, for any caller.",
  request: { query: AgentListQuery },
  responses: {
    200: { description: "Agents", content: { "application/json": { schema: AgentListSchema } } },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

agentsRouter.openapi(listRoute, async (c) => {
  const { limit } = c.req.valid("query");
  const agents = await agentsService(c.env).list(limit);
  return c.json({ agents: agents.filter((a) => !INTERNAL_AGENT_IDS.has(a.id)) }, 200);
});

// POST /v1/agents — register (or refresh) an agent identity
const registerRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["agents"],
  summary: "Register (or refresh) an agent identity",
  description:
    "Open playground: any signed-in user can register agents. Idempotent by id: registers a new agent or refreshes its name/trust tier. A legacy admin token still works as a break-glass fallback. An agent credential may only mint identities at or below its own trust tier.",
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
  const { agent, token } = await agentsService(c.env).register(body, actor);
  return c.json(token ? { agent, token } : { agent }, 201);
});

// POST /v1/agents/{id}/token — mint or rotate an agent credential (owner/admin)
const mintTokenRoute = createRoute({
  method: "post",
  path: "/{id}/token",
  tags: ["agents"],
  summary: "Mint or rotate an agent credential",
  description:
    "Issues a fresh bearer token for an agent and returns it exactly once. Only the agent's owner (or an admin) may rotate it; the previous token is invalidated immediately.",
  middleware: [requireActor],
  request: { params: AgentIdParam },
  responses: {
    201: { description: "Credential issued", content: { "application/json": { schema: MintedTokenSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

agentsRouter.openapi(mintTokenRoute, async (c) => {
  const { id } = c.req.valid("param");
  const actor = c.get("actor");
  const result = await agentsService(c.env).mintToken(id, actor);
  return c.json(result, 201);
});
