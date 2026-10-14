import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, like } from "drizzle-orm";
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
    /** Changes in a repo whose reported head equals a landed commit (event match). */
    findByHead: (repoName: string, headCommit: string) =>
      db
        .select()
        .from(changes)
        .where(and(eq(changes.repoName, repoName), eq(changes.headCommit, headCommit)))
        .limit(5),
    /** Changes in a repo whose id starts with `prefix` (scratch-branch match). */
    findByIdPrefix: (repoName: string, prefix: string) =>
      db
        .select()
        .from(changes)
        .where(and(eq(changes.repoName, repoName), like(changes.id, `${prefix}%`)))
        .limit(5),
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
