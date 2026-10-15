import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

/**
 * RepoCoordinator's own storage schema (Durable Object SQLite).
 *
 * This is deliberately SEPARATE from `src/db/schema.ts` (the shared D1 registry):
 * - D1 holds the global, eventually-consistent registry (tasks, changes, agents).
 * - The coordinator DO holds the strongly-consistent, per-repo coordination state
 *   (leases, counters, event stream) and is the sole authority on "who may touch
 *   which region right now".
 *
 * Queried exclusively through drizzle-orm/durable-sqlite (synchronous).
 */

export const leases = sqliteTable(
  "leases",
  {
    id: text("id").primaryKey(),
    changeId: text("change_id").notNull().unique(),
    agentId: text("agent_id").notNull(),
    repoName: text("repo_name").notNull(),
    /** JSON-serialized canonical Scope. */
    scope: text("scope").notNull(),
    mode: text("mode").notNull(),
    grantedAt: integer("granted_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    /** active | released | expired */
    status: text("status").notNull().default("active"),
  },
  (t) => [index("idx_leases_active").on(t.status, t.expiresAt)],
);

/** Monotonic counters for the dashboard headline ("conflicts prevented"). */
export const counters = sqliteTable("counters", {
  name: text("name").primaryKey(),
  value: integer("value").notNull(),
});

/** Append-only coordination event log (lease.granted / denied / released / expired). */
export const coordinatorEvents = sqliteTable("events", {
  seq: integer("seq").primaryKey({ autoIncrement: true }),
  type: text("type").notNull(),
  changeId: text("change_id"),
  agentId: text("agent_id"),
  repoName: text("repo_name"),
  detail: text("detail"),
  createdAt: integer("created_at").notNull(),
});

/**
 * Living batch context — SPEC §18.1: origin of the idea, plan, decisions,
 * lessons. It compounds and is superseded in place (one row per key), so it
 * lives HERE in the coordinator's DO SQLite — never in D1 (which would turn
 * into a plan-churn dump). Dispatch injects a snapshot of these rows.
 */
export const contextRows = sqliteTable("context", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const coordinatorSchema = { leases, counters, coordinatorEvents, contextRows };
