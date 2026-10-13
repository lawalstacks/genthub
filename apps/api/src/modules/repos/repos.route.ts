import { createRoute, z } from "@hono/zod-openapi";
import { requireActor, createdByOf } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { reposService } from "./repos.service";
import {
  BlobQuery,
  CreateRepoBody,
  ForkRepoBody,
  HistoryQuery,
  ListReposQuery,
  MintTokenBody,
  MintedRepoSchema,
  MintedTokenSchema,
  RepoBlobSchema,
  RepoHistorySchema,
  RepoInfoSchema,
  RepoListSchema,
  RepoNameParam,
  RepoTreeSchema,
  TreeQuery,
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

// GET /v1/repos/{name} — repo metadata (public)
const infoRoute = createRoute({
  method: "get",
  path: "/{name}",
  tags: ["repos"],
  summary: "Get repository metadata (public)",
  request: { params: RepoNameParam },
  responses: {
    200: { description: "Repo", content: { "application/json": { schema: RepoInfoSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(infoRoute, async (c) => {
  const { name } = c.req.valid("param");
  return c.json(await reposService(c.env).info(name), 200);
});

// GET /v1/repos/{name}/tree — directory listing at a ref (public)
const treeRoute = createRoute({
  method: "get",
  path: "/{name}/tree",
  tags: ["repos"],
  summary: "List a directory at a ref (public)",
  description:
    "Contents-style listing. Resolves the ref (branch, tag, or commit) to a commit and returns the immediate children of `path`, each with its repo-relative path for navigation.",
  request: { params: RepoNameParam, query: TreeQuery },
  responses: {
    200: { description: "Tree", content: { "application/json": { schema: RepoTreeSchema } } },
    404: {
      description: "Ref or path not found",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

reposRouter.openapi(treeRoute, async (c) => {
  const { name } = c.req.valid("param");
  return c.json(await reposService(c.env).tree(name, c.req.valid("query")), 200);
});

// GET /v1/repos/{name}/blob — file content at a ref (public)
const blobRoute = createRoute({
  method: "get",
  path: "/{name}/blob",
  tags: ["repos"],
  summary: "Read a file at a ref (public)",
  description:
    "Returns textual content inline (bounded by a size cap); binary or oversized files return metadata only.",
  request: { params: RepoNameParam, query: BlobQuery },
  responses: {
    200: { description: "Blob", content: { "application/json": { schema: RepoBlobSchema } } },
    404: { description: "File not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(blobRoute, async (c) => {
  const { name } = c.req.valid("param");
  const { ref, path } = c.req.valid("query");
  return c.json(await reposService(c.env).blob(name, { ref, path }), 200);
});

// GET /v1/repos/{name}/log — commit history at a ref (public)
const logRoute = createRoute({
  method: "get",
  path: "/{name}/log",
  tags: ["repos"],
  summary: "List commit history at a ref (public)",
  request: { params: RepoNameParam, query: HistoryQuery },
  responses: {
    200: { description: "History", content: { "application/json": { schema: RepoHistorySchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(logRoute, async (c) => {
  const { name } = c.req.valid("param");
  return c.json(await reposService(c.env).history(name, c.req.valid("query")), 200);
});
