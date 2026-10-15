import { drizzle } from "drizzle-orm/d1";
import { desc, eq } from "drizzle-orm";
import { activity } from "../../db/schema";

/** Activity repository — D1 access for the agent work-activity log. */
export function activityRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    insert: (row: typeof activity.$inferInsert) =>
      db.insert(activity).values(row).returning(),

    forChange: (changeId: string, limit: number) =>
      db
        .select()
        .from(activity)
        .where(eq(activity.changeId, changeId))
        .orderBy(desc(activity.createdAt), desc(activity.id))
        .limit(limit),

    forRepo: (repoName: string, limit: number) =>
      db
        .select()
        .from(activity)
        .where(eq(activity.repoName, repoName))
        .orderBy(desc(activity.createdAt), desc(activity.id))
        .limit(limit),
  };
}
