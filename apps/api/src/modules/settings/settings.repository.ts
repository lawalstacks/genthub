import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { settings } from "../../db/schema";

export type SettingsRow = typeof settings.$inferSelect;

/**
 * Settings repository — D1 access for the platform key/value store.
 * The only reader/writer of `v` is `settings.service`, so documents in here
 * (including the BYOK key) never surface through generic routes.
 */
export function settingsRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    get: (k: string) => db.select().from(settings).where(eq(settings.k, k)).limit(1),

    /**
     * Insert or replace the value. `createdBy` is written on insert and kept
     * on conflict (ownership never transfers through an update).
     */
    put: (row: { k: string; v: string; createdBy?: string | null; updatedAt: number }) =>
      db
        .insert(settings)
        .values({
          k: row.k,
          v: row.v,
          createdBy: row.createdBy ?? null,
          updatedAt: row.updatedAt,
        })
        .onConflictDoUpdate({
          target: settings.k,
          set: { v: row.v, updatedAt: row.updatedAt },
        }),

    del: (k: string) => db.delete(settings).where(eq(settings.k, k)),
  };
}
