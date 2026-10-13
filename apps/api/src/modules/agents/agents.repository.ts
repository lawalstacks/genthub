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

    /** Idempotent registration: upsert by id so re-registering refreshes the profile. */
    register: (row: {
      id: string;
      name: string;
      trustTier: number;
      createdBy?: string | null;
      createdAt: number;
    }) =>
      db
        .insert(agents)
        .values(row)
        .onConflictDoUpdate({
          target: agents.id,
          set: { name: row.name, trustTier: row.trustTier },
        })
        .returning(),
  };
}
