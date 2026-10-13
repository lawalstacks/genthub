import { sqliteTable, text, integer, index, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * Tenancy seeds (Phase 8 groundwork, §13 of SPEC):
 * - `createdBy` — stamped from the session on every write so ownership can be
 *   backfilled later without data archaeology.
 * - `visibility` — defaults to `public` (the shared workspace); private scoping
 *   is a later read-filter, never a schema redesign.
 */
export const agents = sqliteTable(
  "agents",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    trustTier: integer("trust_tier").notNull().default(0),
    createdBy: text("created_by"),
    visibility: text("visibility").notNull().default("public"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_agents_trust").on(t.trustTier)],
);

/** A unit of work an agent (or agent team) is dispatched to do. */
export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    goal: text("goal").notNull(),
    baselineRepo: text("baseline_repo"),
    baselineCommit: text("baseline_commit"),
    status: text("status").notNull().default("pending"),
    createdBy: text("created_by"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_tasks_status").on(t.status)],
);

/** Repo registry — mirrors the Artifacts namespace so we can carry ownership
 *  and visibility per repo without changing the Artifacts source of truth. */
export const repositories = sqliteTable("repositories", {
  name: text("name").primaryKey(),
  createdBy: text("created_by"),
  visibility: text("visibility").notNull().default("public"),
  createdAt: integer("created_at").notNull(),
});

/** A human identity. Sessions are signed cookies pointing at a user row. */
export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    handle: text("handle").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

/** Magic-link challenges. Codes are short-lived and single-use. */
export const magicLinks = sqliteTable(
  "magic_links",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    code: text("code").notNull(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    usedAt: integer("used_at"),
  },
  (t) => [index("idx_magic_links_email").on(t.email)],
);

/** A declared agent intent + its change lifecycle row. */
export const changes = sqliteTable(
  "changes",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    agentId: text("agent_id").notNull(),
    repoName: text("repo_name").notNull(),
    branch: text("branch").notNull(),
    intent: text("intent").notNull(),
    // JSON serialized Scope from @genthub/contracts
    scope: text("scope").notNull(),
    status: text("status").notNull().default("declared"),
    headCommit: text("head_commit"),
    mergedCommit: text("merged_commit"),
    mergedAt: integer("merged_at"),
    createdBy: text("created_by"),
    visibility: text("visibility").notNull().default("public"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_changes_task").on(t.taskId),
    index("idx_changes_agent").on(t.agentId),
    index("idx_changes_status").on(t.status),
  ],
);

/**
 * A recorded review of a change. Tier 0 is deterministic and runs on every
 * push (scope verification, blast radius). Higher tiers — agent reviewers,
 * cross-agent review, human spot-checks — gate promotion in Phase 5.
 */
export const reviews = sqliteTable(
  "reviews",
  {
    id: text("id").primaryKey(),
    changeId: text("change_id").notNull(),
    tier: integer("tier").notNull().default(0),
    // "pass" | "fail" | "review" (unverifiable — needs a human or higher tier)
    verdict: text("verdict").notNull(),
    // JSON ReviewSignals
    signals: text("signals").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_reviews_change").on(t.changeId)],
);