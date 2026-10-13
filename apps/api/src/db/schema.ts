import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";

/** An agent identity that can hold leases and author changes. */
export const agents = sqliteTable(
  "agents",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    trustTier: integer("trust_tier").notNull().default(0),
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
    createdAt: integer("created_at").notNull(),
  },
  (t) => [index("idx_tasks_status").on(t.status)],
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
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_changes_task").on(t.taskId),
    index("idx_changes_agent").on(t.agentId),
    index("idx_changes_status").on(t.status),
  ],
);