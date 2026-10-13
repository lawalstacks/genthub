import { Hono } from "hono";
import { requireAdmin } from "../lib/auth";
import * as artifacts from "../lib/artifacts";

/** Artifacts repo lifecycle: create, fork, token minting, listing. */
export const repos = new Hono<{ Bindings: Env }>();

// GET /v1/repos — list repos in the namespace
repos.get("/", async (c) => {
  const limit = c.req.query("limit") ? Number(c.req.query("limit")) : 100;
  const page = await artifacts.listRepos(c.env, limit);
  return c.json({ repos: page });
});

// POST /v1/repos — create a repo; returns remote + initial write token
repos.post("/", requireAdmin, async (c) => {
  const body = (await c.req.json()) as { name?: string; description?: string; readOnly?: boolean };
  if (!body.name) return c.json({ error: "name required" }, 400);
  try {
    const repo = await artifacts.createRepo(c.env, body.name, {
      description: body.description,
      readOnly: body.readOnly ?? false,
    });
    return c.json(repo, 201);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

// POST /v1/repos/:name/fork — isolate a working copy for an agent
repos.post("/:name/fork", requireAdmin, async (c) => {
  const source = c.req.param("name");
  if (!source) return c.json({ error: "repo name required" }, 400);
  const body = (await c.req.json()) as { name?: string; description?: string };
  if (!body.name) return c.json({ error: "fork name required" }, 400);
  try {
    const repo = await artifacts.forkRepo(c.env, source, body.name, {
      description: body.description,
      defaultBranchOnly: true,
    });
    return c.json(repo, 201);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});

// POST /v1/repos/:name/tokens — mint a short-lived scoped git token
repos.post("/:name/tokens", requireAdmin, async (c) => {
  const repoName = c.req.param("name");
  if (!repoName) return c.json({ error: "repo name required" }, 400);
  const body = (await c.req.json()) as { scope?: "read" | "write"; ttl?: number };
  const scope = body.scope ?? "read";
  const ttl = Math.min(Math.max(body.ttl ?? 3600, 60), 86400);
  try {
    const token = await artifacts.mintToken(c.env, repoName, scope, ttl);
    return c.json({ repo: repoName, scope, ttlSeconds: ttl, ...token }, 201);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
});