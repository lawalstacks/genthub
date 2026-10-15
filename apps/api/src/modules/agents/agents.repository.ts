import { drizzle } from "drizzle-orm/d1";
import { desc, eq } from "drizzle-orm";
import { agents } from "../../db/schema";

/** Agents repository — D1 access for the agent registry. */
export function agentsRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    list: (limit: number) =>
      db.select().from(agents).orderBy(desc(agents.createdAt)).limit(limit),

    findById: (id: string) => db.select().from(agents).where(eq(agents.id, id)).limit(1),

    /** Resolve an agent from the non-secret prefix embedded in its bearer token. */
    findByTokenPrefix: (prefix: string) =>
      db.select().from(agents).where(eq(agents.tokenPrefix, prefix)).limit(1),

    /** Idempotent registration: upsert by id so re-registering refreshes the profile. */
    register: (row: {
      id: string;
      name: string;
      trustTier: number;
      allowedScopes?: string | null;
      createdBy?: string | null;
      createdAt: number;
    }) => {
      const set: Record<string, unknown> = {
        name: row.name,
        trustTier: row.trustTier,
      };
      // Only overwrite the lane when a caller explicitly provides one, so a
      // re-register does not silently widen it.
      if (row.allowedScopes !== undefined) {
        set.allowedScopes = row.allowedScopes;
      }
      return db
        .insert(agents)
        .values(row)
        .onConflictDoUpdate({
          target: agents.id,
          set,
        })
        .returning();
    },

    /** Store (or rotate) an agent's credential hash + display prefix. */
    setToken: (id: string, token: { hash: string; prefix: string; createdAt: number }) =>
      db
        .update(agents)
        .set({
          tokenHash: token.hash,
          tokenPrefix: token.prefix,
          tokenCreatedAt: token.createdAt,
        })
        .where(eq(agents.id, id))
        .returning(),
  };
}
