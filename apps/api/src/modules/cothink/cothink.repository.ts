import { drizzle } from "drizzle-orm/d1";
import { desc, eq } from "drizzle-orm";
import { cothinkSessions } from "../../db/schema";

export type CothinkSessionRow = typeof cothinkSessions.$inferSelect;

/**
 * Cothink session index — D1 access for the panel's session list. The
 * transcript itself lives on the Thinker (DO storage keyed by session id);
 * this module only tracks ownership, titles, and recency.
 *
 * Sessions never cross actors: every read goes through `actorKey`.
 */
export function cothinkRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    /** The actor's threads, most recently active first. */
    listFor: (actorKey: string) =>
      db
        .select()
        .from(cothinkSessions)
        .where(eq(cothinkSessions.actorKey, actorKey))
        .orderBy(desc(cothinkSessions.updatedAt))
        .limit(100),

    get: (id: string) =>
      db
        .select()
        .from(cothinkSessions)
        .where(eq(cothinkSessions.id, id))
        .limit(1),

    create: (row: {
      id: string;
      actorKey: string;
      title: string;
      createdAt: number;
      updatedAt: number;
    }) => db.insert(cothinkSessions).values(row).returning(),

    /**
     * Bump recency after a delivered turn; set the title only while the
     * caller passes one (first message names an untitled thread).
     */
    touch: (id: string, updatedAt: number, title?: string) =>
      db
        .update(cothinkSessions)
        .set(title !== undefined ? { updatedAt, title } : { updatedAt })
        .where(eq(cothinkSessions.id, id)),
  };
}
