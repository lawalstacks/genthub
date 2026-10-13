import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq } from "drizzle-orm";
import { changes, reviews, tasks } from "../../db/schema";

/** Changes repository — D1 access for the change registry. */
export function changesRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    list: (filters: { repo?: string; status?: string; limit?: number }) => {
      const where = [
        filters.repo ? eq(changes.repoName, filters.repo) : undefined,
        filters.status ? eq(changes.status, filters.status) : undefined,
      ].filter((c) => c !== undefined);
      return db
        .select()
        .from(changes)
        .where(and(...where))
        .orderBy(desc(changes.createdAt))
        .limit(filters.limit ?? 100);
    },
    insert: (row: typeof changes.$inferInsert) => db.insert(changes).values(row),
    findById: (id: string) =>
      db.select().from(changes).where(eq(changes.id, id)).limit(1),
    findTask: (id: string) => db.select().from(tasks).where(eq(tasks.id, id)).limit(1),
    setStatus: (id: string, status: string) =>
      db.update(changes).set({ status }).where(eq(changes.id, id)),
    setHead: (id: string, headCommit: string, status: string) =>
      db.update(changes).set({ headCommit, status }).where(eq(changes.id, id)),
    setMerged: (id: string, mergeCommit: string | null, mergedAt: number) =>
      db
        .update(changes)
        .set({ status: "merged", mergedCommit: mergeCommit, mergedAt })
        .where(eq(changes.id, id)),
    insertReview: (row: typeof reviews.$inferInsert) => db.insert(reviews).values(row),
    listReviews: (changeId: string) =>
      db
        .select()
        .from(reviews)
        .where(eq(reviews.changeId, changeId))
        .orderBy(desc(reviews.createdAt)),
  };
}
