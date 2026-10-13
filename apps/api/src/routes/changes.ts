import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import type { Scope } from "@genthub/contracts";
import { canonicalScope, scopesOverlap } from "@genthub/core";
import { requireAdmin } from "../lib/auth";
import { changes, tasks } from "../db/schema";

/**
 * Change declaration — Phase 0 keeps the registry row.
 * Phase 1 adds the lease decision inside the coordinator Durable Object.
 */
export const changesRouter = new Hono<{ Bindings: Env }>();

// POST /v1/changes — declare an agent's intent (creates a change row, "declared")
changesRouter.post("/", requireAdmin, async (c) => {
  const body = (await c.req.json()) as {
    taskId?: string;
    agentId?: string;
    repoName?: string;
    branch?: string;
    intent?: string;
    scope?: Scope;
  };
  if (!body.taskId || !body.agentId || !body.repoName || !body.intent || !body.scope) {
    return c.json({ error: "taskId, agentId, repoName, intent, scope required" }, 400);
  }
  const db = drizzle(c.env.DB);

  const [task] = await db.select().from(tasks).where(eq(tasks.id, body.taskId)).limit(1);
  if (!task) return c.json({ error: "task not found" }, 404);

  const canonical = canonicalScope(body.scope);
  const id = crypto.randomUUID();
  await db.insert(changes).values({
    id,
    taskId: body.taskId,
    agentId: body.agentId,
    repoName: body.repoName,
    branch: body.branch ?? "main",
    intent: body.intent,
    scope: JSON.stringify(canonical),
    status: "declared",
    createdAt: Date.now(),
  });
  return c.json({ change: { id, status: "declared", scope: canonical } }, 201);
});

// GET /v1/changes/:id — change + scope
changesRouter.get("/:id", requireAdmin, async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "change id required" }, 400);
  const db = drizzle(c.env.DB);
  const [change] = await db.select().from(changes).where(eq(changes.id, id)).limit(1);
  if (!change) return c.json({ error: "not found" }, 404);
  return c.json({
    change: { ...change, scope: JSON.parse(change.scope) as Scope },
  });
});

// POST /v1/changes/check-overlap — pure predicate exposed for tooling/agents
changesRouter.post("/check-overlap", requireAdmin, async (c) => {
  const body = (await c.req.json()) as { a?: Scope; b?: Scope };
  if (!body.a || !body.b) return c.json({ error: "a and b scopes required" }, 400);
  const overlap = scopesOverlap(body.a, body.b);
  return c.json({ overlap });
});