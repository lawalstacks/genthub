import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq } from "drizzle-orm";
import { runs } from "../../db/schema";

/** Runs repository — D1 access for the managed-run ledger. */
export function runsRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    list: (limit: number) =>
      db.select().from(runs).orderBy(desc(runs.createdAt)).limit(limit),

    listByTask: (taskId: string) =>
      db
        .select()
        .from(runs)
        .where(eq(runs.taskId, taskId))
        .orderBy(desc(runs.createdAt)),

    findById: (id: string) => db.select().from(runs).where(eq(runs.id, id)).limit(1),

    /**
     * A run of this task that works in the named fork. Declare-time integrity
     * check: an agent may only bind a change to a fork that dispatch actually
     * created for one of its task's runs.
     */
    findByTaskAndFork: (taskId: string, forkRepo: string) =>
      db
        .select()
        .from(runs)
        .where(and(eq(runs.taskId, taskId), eq(runs.forkRepo, forkRepo)))
        .limit(1),

    insert: (row: typeof runs.$inferInsert) => db.insert(runs).values(row).returning(),

    update: (id: string, patch: Partial<typeof runs.$inferInsert>) =>
      db.update(runs).set(patch).where(eq(runs.id, id)).returning(),
  };
}
