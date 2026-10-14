import { createRoute, z } from "@hono/zod-openapi";
import { requireActor, createdByOf } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { reposService } from "./repos.service";
import {
  CreateRepoBody,
  ForkRepoBody,
  ListReposQuery,
  MintTokenBody,
  MintedRepoSchema,
  MintedTokenSchema,
  RepoListSchema,
  RepoNameParam,
} from "./repos.validator";

/** Artifacts repo lifecycle: create, fork, scoped-token minting, listing. */
export const reposRouter = createRouter();

type RepoSummary = z.infer<typeof RepoListSchema>["repos"][number];

// GET /v1/repos — list repos in the namespace (public)
const listRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["repos"],
  summary: "List repositories in the namespace",
  request: { query: ListReposQuery },
  responses: {
    200: {
      description: "Repositories",
      content: { "application/json": { schema: RepoListSchema } },
    },
  },
});

reposRouter.openapi(listRoute, async (c) => {
  const { limit } = c.req.valid("query");
  const repos = (await reposService(c.env).list(limit)) as RepoSummary[];
  return c.json({ repos }, 200);
});

// POST /v1/repos — create a repo; returns remote + initial write token
const createRoute_ = createRoute({
  method: "post",
  path: "/",
  tags: ["repos"],
  summary: "Create a repository",
  description:
    "Open playground: any signed-in user can create a repo in the bound Artifacts namespace. Returns the remote + a write token, and stamps the actor as creator. A legacy admin token still works as a break-glass fallback.",
  middleware: [requireActor],
  request: {
    body: { content: { "application/json": { schema: CreateRepoBody } } },
  },
  responses: {
    201: {
      description: "Created",
      content: { "application/json": { schema: MintedRepoSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(createRoute_, async (c) => {
  const body = c.req.valid("json");
  const actor = c.get("actor");
  const repo = await reposService(c.env).create(body, createdByOf(actor));
  return c.json(repo, 201);
});

// POST /v1/repos/{name}/fork — isolate a working copy for an agent
const forkRoute = createRoute({
  method: "post",
  path: "/{name}/fork",
  tags: ["repos"],
  summary: "Fork a repository",
  middleware: [requireActor],
  request: {
    params: RepoNameParam,
    body: { content: { "application/json": { schema: ForkRepoBody } } },
  },
  responses: {
    201: {
      description: "Forked",
      content: { "application/json": { schema: MintedRepoSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(forkRoute, async (c) => {
  const { name } = c.req.valid("param");
  const body = c.req.valid("json");
  const actor = c.get("actor");
  const repo = await reposService(c.env).fork(name, body, createdByOf(actor));
  return c.json(repo, 201);
});

// POST /v1/repos/{name}/tokens — mint a short-lived scoped git token
const mintRoute = createRoute({
  method: "post",
  path: "/{name}/tokens",
  tags: ["repos"],
  summary: "Mint a short-lived repo-scoped git token",
  middleware: [requireActor],
  request: {
    params: RepoNameParam,
    body: { content: { "application/json": { schema: MintTokenBody } } },
  },
  responses: {
    201: {
      description: "Minted",
      content: { "application/json": { schema: MintedTokenSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(mintRoute, async (c) => {
  const { name } = c.req.valid("param");
  const { scope, ttl } = c.req.valid("json");
  const actor = c.get("actor");
  const minted = await reposService(c.env).mintToken(name, scope, ttl, actor);
  return c.json({ repo: name, scope, ...minted }, 201);
});
