import { Hono } from "hono";
import { drizzle } from "drizzle-orm/d1";
import { eq, desc } from "drizzle-orm";
import { requireAdmin } from "../lib/auth";
import { tasks, changes } from "../db/schema";

/** Task registry over D1. */
export const tasksRouter = new Hono<{ Bindings: Env }>();

// GET /v1/tasks — list tasks (newest first)
tasksRouter.get("/", requireAdmin, async (c) => {
  const db = drizzle(c.env.DB);
  const rows = await db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(100);
  return c.json({ tasks: rows });
});

// POST /v1/tasks — create a task (a unit of work for agents)
tasksRouter.post("/", requireAdmin, async (c) => {
  const body = (await c.req.json()) as {
    goal?: string;
    baselineRepo?: string;
    baselineCommit?: string;
  };
  if (!body.goal) return c.json({ error: "goal required" }, 400);
  const db = drizzle(c.env.DB);
  const now = Date.now();
  const id = crypto.randomUUID();
  await db.insert(tasks).values({
    id,
    goal: body.goal,
    baselineRepo: body.baselineRepo ?? null,
    baselineCommit: body.baselineCommit ?? null,
    status: "pending",
    createdAt: now,
  });
  return c.json({ task: { id, goal: body.goal, status: "pending", createdAt: now } }, 201);
});

// GET /v1/tasks/:id — task detail + its changes
tasksRouter.get("/:id", requireAdmin, async (c) => {
  const id = c.req.param("id");
  if (!id) return c.json({ error: "task id required" }, 400);
  const db = drizzle(c.env.DB);
  const [task] = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
  if (!task) return c.json({ error: "not found" }, 404);
  const taskChanges = await db.select().from(changes).where(eq(changes.taskId, id)).limit(100);
  return c.json({ task, changes: taskChanges });
});