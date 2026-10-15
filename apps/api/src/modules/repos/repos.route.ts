import { createRoute, z } from "@hono/zod-openapi";
import { requireActor, createdByOf } from "../../lib/actor";
import { ErrorSchema, createRouter } from "../../lib/openapi";
import { reposService } from "./repos.service";
import { readContext } from "../runs/dispatch-context";
import {
  BlobQuery,
  CommitParam,
  CreateRepoBody,
  EntriesQuery,
  ForkRepoBody,
  HistoryQuery,
  ImportRepoBody,
  ListReposQuery,
  MintTokenBody,
  MintedRepoSchema,
  MintedTokenSchema,
  RepoContextSchema,
  RepoSeededSchema,
  SeedRepoBody,
  RepoBlobSchema,
  RepoBranchesSchema,
  RepoCommitDetailSchema,
  RepoDeletedSchema,
  RepoEntriesSchema,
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

// POST /v1/repos/import — import a public git remote (e.g. GitHub)
const importRoute = createRoute({
  method: "post",
  path: "/import",
  tags: ["repos"],
  summary: "Import a repository from a public git remote",
  description:
    "Imports a public HTTPS git remote (e.g. a public GitHub repo) into a new Artifacts repo. Private remotes are not supported by the binding (no credentials) and return `remote_auth_required`; mirror those manually.",
  middleware: [requireActor],
  request: {
    body: { content: { "application/json": { schema: ImportRepoBody } } },
  },
  responses: {
    201: {
      description: "Imported",
      content: { "application/json": { schema: MintedRepoSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    409: { description: "Name taken", content: { "application/json": { schema: ErrorSchema } } },
    502: {
      description: "Remote unreachable",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

reposRouter.openapi(importRoute, async (c) => {
  const body = c.req.valid("json");
  const actor = c.get("actor");
  return c.json(await reposService(c.env).importRepo(body, createdByOf(actor)), 201);
});

// DELETE /v1/repos/{name} — permanently delete a repo (owner or admin)
const deleteRepoRoute = createRoute({
  method: "delete",
  path: "/{name}",
  tags: ["repos"],
  summary: "Delete a repository",
  description:
    "Permanently deletes the Artifacts repo and its tokens. Owner-only (admin break-glass allowed). Irreversible.",
  middleware: [requireActor],
  request: { params: RepoNameParam },
  responses: {
    200: {
      description: "Deleted",
      content: { "application/json": { schema: RepoDeletedSchema } },
    },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: { description: "Forbidden — not the owner", content: { "application/json": { schema: ErrorSchema } } },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(deleteRepoRoute, async (c) => {
  const { name } = c.req.valid("param");
  const actor = c.get("actor");
  return c.json(await reposService(c.env).remove(name, actor), 200);
});

// GET /v1/repos/{name}/context — the coordinator's context snapshot (public)
//
// The read side of SPEC §18.1's anti-divergence property: MCP's
// `genthub_show_context` and any other client read the same rows + siblings
// + version a dispatched run sees. Reads never mutate the DO's memory.
const contextRoute = createRoute({
  method: "get",
  path: "/{name}/context",
  tags: ["repos"],
  summary: "Coordinator context snapshot (genthub_show_context)",
  description:
    "Living-context rows (origin/plan/lessons) from the coordinator DO, the rendered block injected into runs, ledger siblings, and the content-addressed version id.",
  request: { params: RepoNameParam },
  responses: {
    200: {
      description: "Context snapshot",
      content: { "application/json": { schema: RepoContextSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
  },
});

reposRouter.openapi(contextRoute, async (c) => {
  const { name } = c.req.valid("param");
  const snap = await readContext(c.env, name);
  return c.json({ repo: name, ...snap }, 200);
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

// POST /v1/repos/{name}/seed — create the first commit on an empty repo
const seedRoute = createRoute({
  method: "post",
  path: "/{name}/seed",
  tags: ["repos"],
  summary: "Seed an empty repository",
  description:
    "Creates the first commit (a README by default) on the target ref so runs have a ref to merge into. " +
    "Dispatch and fleet return `repo_unseeded` until a repo has one commit. " +
    "Idempotent: an already-seeded repo reports `seeded: false` and is left untouched. " +
    "Owner-only (admin break-glass allowed).",
  middleware: [requireActor],
  request: {
    params: RepoNameParam,
    body: { content: { "application/json": { schema: SeedRepoBody } } },
  },
  responses: {
    200: {
      description: "Seeded, or already seeded",
      content: { "application/json": { schema: RepoSeededSchema } },
    },
    400: { description: "Bad request", content: { "application/json": { schema: ErrorSchema } } },
    401: { description: "Unauthorized", content: { "application/json": { schema: ErrorSchema } } },
    403: {
      description: "Forbidden — not the owner",
      content: { "application/json": { schema: ErrorSchema } },
    },
    404: { description: "Not found", content: { "application/json": { schema: ErrorSchema } } },
    409: {
      description: "Repo is read-only (`repo_read_only`)",
      content: { "application/json": { schema: ErrorSchema } },
    },
    502: {
      description: "Seeding failed in the runner (`seed_failed`)",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

reposRouter.openapi(seedRoute, async (c) => {
  const { name } = c.req.valid("param");
  const body = c.req.valid("json");
  const actor = c.get("actor");
  return c.json(await reposService(c.env).seed(name, body, actor), 200);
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

// GET /v1/repos/{name}/branches — branches from the git ref advertisement (public)
const branchesRoute = createRoute({
  method: "get",
  path: "/{name}/branches",
  tags: ["repos"],
  summary: "List repository branches (public)",
  description:
    "Enumerates branches from the Git protocol ref advertisement (what `git ls-remote` reads) — the Artifacts binding cannot list refs. The default branch is resolved from the HEAD symref.",
  request: { params: RepoNameParam },
  responses: {
    200: {
      description: "Branches",
      content: { "application/json": { schema: RepoBranchesSchema } },
    },
    404: { description: "Repo not found", content: { "application/json": { schema: ErrorSchema } } },
    502: {
      description: "Could not read the ref advertisement",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

reposRouter.openapi(branchesRoute, async (c) => {
  const { name } = c.req.valid("param");
  return c.json(await reposService(c.env).branches(name), 200);
});

// GET /v1/repos/{name}/entries — flat recursive paths at a ref (public)
const entriesRoute = createRoute({
  method: "get",
  path: "/{name}/entries",
  tags: ["repos"],
  summary: "List every path in a repo at a ref (public)",
  description:
    "Flat, recursive listing of all paths (files and directories) at a ref. Bounded by a server-side walk limit; powers the console file finder.",
  request: { params: RepoNameParam, query: EntriesQuery },
  responses: {
    200: { description: "Entries", content: { "application/json": { schema: RepoEntriesSchema } } },
    404: {
      description: "Ref or repo not found",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

reposRouter.openapi(entriesRoute, async (c) => {
  const { name } = c.req.valid("param");
  return c.json(await reposService(c.env).entries(name, c.req.valid("query")), 200);
});

// GET /v1/repos/{name}/commits/{hash} — one commit + its file-level diff (public)
const commitDetailRoute = createRoute({
  method: "get",
  path: "/{name}/commits/{hash}",
  tags: ["repos"],
  summary: "Get a commit and its changed files (public)",
  description:
    "Returns a commit's metadata and the file-level name-status diff against its first parent — i.e. what changed in this commit.",
  request: { params: CommitParam },
  responses: {
    200: {
      description: "Commit",
      content: { "application/json": { schema: RepoCommitDetailSchema } },
    },
    404: {
      description: "Repo or commit not found",
      content: { "application/json": { schema: ErrorSchema } },
    },
  },
});

reposRouter.openapi(commitDetailRoute, async (c) => {
  const { name, hash } = c.req.valid("param");
  return c.json(await reposService(c.env).commit(name, hash), 200);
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
