import { and, desc, eq, gt, isNull, lte } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { magicLinks, users } from "../../db/schema";

/**
 * Auth repository — D1 access for identities and magic-link challenges.
 * The ONLY place this module talks to D1; service/route stay storage-agnostic.
 */
export function authRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    findUserByEmail: (email: string) =>
      db.select().from(users).where(eq(users.email, email)).limit(1),

    findUserById: (id: string) => db.select().from(users).where(eq(users.id, id)).limit(1),

    createUser: (row: typeof users.$inferInsert) => db.insert(users).values(row).returning(),

    /** Most recent unused challenge for an email (for rate limiting). */
    recentUnused: (email: string) =>
      db
        .select()
        .from(magicLinks)
        .where(and(eq(magicLinks.email, email), isNull(magicLinks.usedAt)))
        .orderBy(desc(magicLinks.createdAt))
        .limit(1),

    /** Unused + unexpired challenges for an email — candidates for verification. */
    liveCandidates: (email: string, now: number) =>
      db
        .select()
        .from(magicLinks)
        .where(and(eq(magicLinks.email, email), isNull(magicLinks.usedAt), gt(magicLinks.expiresAt, now)))
        .orderBy(desc(magicLinks.createdAt))
        .limit(5),

    insertLink: (row: typeof magicLinks.$inferInsert) => db.insert(magicLinks).values(row),

    markUsed: (id: string, now: number) =>
      db.update(magicLinks).set({ usedAt: now }).where(eq(magicLinks.id, id)),

    deleteExpired: (now: number) => db.delete(magicLinks).where(lte(magicLinks.expiresAt, now)),
  };
}