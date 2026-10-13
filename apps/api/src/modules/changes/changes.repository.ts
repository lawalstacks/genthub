import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { changes, tasks } from "../../db/schema";

/** Changes repository — D1 access for the change registry. */
export function changesRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    insert: (row: typeof changes.$inferInsert) => db.insert(changes).values(row),
    findById: (id: string) =>
      db.select().from(changes).where(eq(changes.id, id)).limit(1),
    findTask: (id: string) => db.select().from(tasks).where(eq(tasks.id, id)).limit(1),
    setStatus: (id: string, status: string) =>
      db.update(changes).set({ status }).where(eq(changes.id, id)),
  };
}
