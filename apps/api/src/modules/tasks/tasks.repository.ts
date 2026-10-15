import { drizzle } from "drizzle-orm/d1";
import { desc, eq } from "drizzle-orm";
import { changes, tasks } from "../../db/schema";

/** Tasks repository — D1 access for the task registry. */
export function tasksRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    list: () => db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(100),
    findById: (id: string) => db.select().from(tasks).where(eq(tasks.id, id)).limit(1),
    insert: (row: typeof tasks.$inferInsert) => db.insert(tasks).values(row),
    /** Patch declarative lifecycle fields (status / assignee). */
    update: (
      id: string,
      patch: Partial<Pick<typeof tasks.$inferInsert, "status" | "assigneeAgentId">>,
    ) =>
      db.update(tasks).set(patch).where(eq(tasks.id, id)).returning(),
    changesFor: (taskId: string) =>
      db.select().from(changes).where(eq(changes.taskId, taskId)).limit(100),
  };
}

