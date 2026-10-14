import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq } from "drizzle-orm";
import { reviewRequests } from "../../db/schema";

/** Reviews repository — D1 access for second-party review requests. */
export function reviewsRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    insert: (row: typeof reviewRequests.$inferInsert) => db.insert(reviewRequests).values(row),
    findById: (id: string) =>
      db.select().from(reviewRequests).where(eq(reviewRequests.id, id)).limit(1),
    listForChange: (changeId: string) =>
      db
        .select()
        .from(reviewRequests)
        .where(eq(reviewRequests.changeId, changeId))
        .orderBy(desc(reviewRequests.createdAt))
        .limit(50),
    /** An approved second-party review for this change, if any (promote gate). */
    approvedFor: (changeId: string) =>
      db
        .select()
        .from(reviewRequests)
        .where(
          and(eq(reviewRequests.changeId, changeId), eq(reviewRequests.status, "approved")),
        )
        .limit(1),
    setStatus: (id: string, patch: Partial<typeof reviewRequests.$inferInsert>) =>
      db.update(reviewRequests).set(patch).where(eq(reviewRequests.id, id)),
  };
}
