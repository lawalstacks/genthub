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
/**
 * Fact-anchored timers. Armed in the same transaction that records the
 * pending fact (a review requested, a change that finished without
 * landing), fired on the DO alarm exactly when that fact has waited too
 * long. No periodic sweep exists anywhere: every wakeup traces to a fact
 * and its own deadline.
 */
export const deadlines = sqliteTable(
  "deadlines",
  {
    id: text("id").primaryKey(),
    /** review_aging | change_unpromoted | task_stalled */
    kind: text("kind").notNull(),
    /** The fact this timer belongs to (change id / task id). */
    entityKey: text("entity_key").notNull(),
    repoName: text("repo_name").notNull(),
    /** JSON context carried into the wake when the deadline fires. */
    detail: text("detail"),
    dueAt: integer("due_at").notNull(),
    /** Re-arm interval while the fact stays unresolved (escalation ladder). */
    intervalMs: integer("interval_ms").notNull(),
    firedCount: integer("fired_count").notNull().default(0),
    maxFires: integer("max_fires").notNull(),
    /** active | exhausted */
    status: text("status").notNull().default("active"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_deadlines_due").on(t.status, t.dueAt)],
);

/**
 * The outbox of wakeups for the Thinker. Written in the same transaction
 * as the event that justifies it, delivered best-effort immediately and
 * retried on the DO alarm with bounded backoff; the Thinker dedupes on
 * `key` and guards entity state, so at-least-once is safe end to end.
 */
export const wakes = sqliteTable(
  "wakes",
  {
    /** Stable idempotency key: `evt:<seq>` or `dl:<deadlineId>:<fire>`. */
    key: text("key").primaryKey(),
    /** run_failed | run_blocked | review_requested | … (see classifyEvent). */
    kind: text("kind").notNull(),
    repoName: text("repo_name").notNull(),
    entityKey: text("entity_key").notNull(),
    detail: text("detail"),
    /** pending | delivered | abandoned */
    status: text("status").notNull().default("pending"),
    deliverBy: integer("deliver_by").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_wakes_pending").on(t.status, t.deliverBy)],
);

export const contextRows = sqliteTable("context", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const coordinatorSchema = { leases, counters, coordinatorEvents, contextRows, deadlines, wakes };
