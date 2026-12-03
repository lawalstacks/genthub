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
    // JSON array of path prefixes this agent may declare work in ("what it can
    // do"). NULL/empty = the whole repo. Enforced at declare time.
    allowedScopes: text("allowed_scopes"),
    createdBy: text("created_by"),
    visibility: text("visibility").notNull().default("public"),
    // Agent credential: the raw token is shown once at mint time; we persist
    // only its SHA-256 hash. `tokenPrefix` is a short non-secret label for the
    // dashboard ("agt_ab12…"). Rotating replaces both.
    tokenHash: text("token_hash"),
    tokenPrefix: text("token_prefix"),
    tokenCreatedAt: integer("token_created_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_agents_trust").on(t.trustTier),
    // Agent tokens are looked up by their non-secret prefix (SQLite allows many
    // NULLs in a UNIQUE index, so token-less agents are unaffected).
    uniqueIndex("agents_token_prefix_unique").on(t.tokenPrefix),
  ],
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
    // The agent (or team) currently dispatched to this task. Null = unassigned.
    assigneeAgentId: text("assignee_agent_id"),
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
  // Artifacts cannot mutate repo metadata after create, so the mirror
  // carries what the git host cannot: the editable description.
  description: text("description"),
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
    /**
     * Fork-per-run isolation: when set, this change works inside the named
     * fork (pushes, validation reads) and only the lease token writes the
     * canonical ref at promote. Null = shared-repo flow (external agents).
     */
    forkRepo: text("fork_repo"),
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

/**
 * Agent work activity — the high-frequency layer under coordination.
 *
 * Coordination events (leases, change lifecycle) are coarse milestones that
 * ride the hibernatable WebSocket bus. Everything an agent *does* in between
 * ("cloned", "editing auth/session.ts", "tests: 12 passed") is appended here in
 * D1, so detail is durable + queryable without waking a Durable Object per step.
 * `repoName`/`changeId` are nullable so repo-scoped activity (an agent thinking
 * about which task to pick up) can be recorded before a change exists.
 */
export const activity = sqliteTable(
  "activity",
  {
    id: text("id").primaryKey(),
    repoName: text("repo_name"),
    changeId: text("change_id"),
    agentId: text("agent_id"),
    /** Broad category: "change" | "task" | "agent". */
    kind: text("kind").notNull().default("change"),
    /** Machine-readable step, e.g. "cloned" | "editing" | "tests" | "pushed". */
    type: text("type").notNull(),
    message: text("message"),
    /** Optional JSON blob of structured detail. */
    detail: text("detail"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_activity_change").on(t.changeId, t.createdAt),
    index("idx_activity_repo").on(t.repoName, t.createdAt),
  ],
);

/**
 * A managed run — one dispatch of a task to a runner. The runner performs the
 * whole coordination loop (declare → lease → clone → edit → push → promote) in a
 * sandbox; this row is the durable record the console and API read back.
 *
 * The Workflow owns execution durability (`workflowId`); the queue owns
 * admission. This table is the join between a task and what actually happened.
 */
export const runs = sqliteTable(
  "runs",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull(),
    repoName: text("repo_name").notNull(),
    agentId: text("agent_id"),
    /** "queued" | "running" | "done" | "failed" | "blocked" */
    status: text("status").notNull().default("queued"),
    /** The Workflow instance that executes this run. */
    workflowId: text("workflow_id"),
    /** The change the run declared, once the lease is granted. */
    changeId: text("change_id"),
    goal: text("goal").notNull(),
    /** JSON: the run input ({ paths, intent, targetRef }). */
    input: text("input"),
    /**
     * The run's own fork of the baseline (`forkNameFor`: `fork-<repo>-<run12>`,
     * agent included when known), created by dispatch before the run is
     * enqueued. The sandbox works exclusively in here; the canonical ref is
     * only written at promote.
     */
    forkRepo: text("fork_repo"),
    /** JSON: the runner result ({ status, head, merge, steps }). */
    result: text("result"),
    /** Human-readable failure detail. */
    error: text("error"),
    /**
     * Audit pointer (SPEC §18.1): content-addressed id of the context
     * snapshot this run was dispatched with. D1 keeps this ONE pointer —
     * the living context rows themselves stay in the coordinator DO.
     */
    contextVersion: text("context_version"),
    createdBy: text("created_by"),
    createdAt: integer("created_at").notNull(),
    startedAt: integer("started_at"),
    finishedAt: integer("finished_at"),
  },
  (t) => [
    index("idx_runs_task").on(t.taskId),
    index("idx_runs_status").on(t.status),
    index("idx_runs_repo").on(t.repoName, t.createdAt),
  ],
);

/**
 * Platform settings: a tiny key/value store for operator configuration.
 * Values are JSON documents owned by the settings module — the only reader
 * and writer of `v` is `settings.service`, so secrets in here (the BYOK model
 * key) never surface through generic routes.
 */
export const settings = sqliteTable("settings", {
  /** Setting id, e.g. "model". */
  k: text("k").primaryKey(),
  /** JSON document. Shape owned by settings.service. */
  v: text("v").notNull(),
  /** First writer; later writes are gated by isOwner (admins always pass). */
  createdBy: text("created_by"),
  updatedAt: integer("updated_at").notNull(),
});

/**
 * A second-party review of a change (Phase 3). Together with the tier-0
 * deterministic review this forms the conjunctive promote gate for tier-1
 * agents: the diff verified clean AND a different identity approved.
 *
 * Self-review is impossible by construction: `respond` rejects any responder
 * whose identity equals the change's author, so an approval row in here is
 * always someone else's judgement.
 */
export const reviewRequests = sqliteTable(
  "review_requests",
  {
    id: text("id").primaryKey(),
    changeId: text("change_id").notNull(),
    repoName: text("repo_name").notNull(),
    /** Who asked for the review (usually the change's author). */
    requestedBy: text("requested_by").notNull(),
    /** Specific reviewer identity; NULL = open to any eligible reviewer. */
    requestedFrom: text("requested_from"),
    /** "pending" | "approved" | "rejected" */
    status: text("status").notNull().default("pending"),
    /** Who responded (never the change's author — enforced server-side). */
    respondedBy: text("responded_by"),
    /** Free-text verdict reason; surfaced in the ledger. */
    reason: text("reason"),
    createdAt: integer("created_at").notNull(),
    respondedAt: integer("responded_at"),
  },
  (t) => [
    index("idx_review_requests_change").on(t.changeId),
    index("idx_review_requests_repo").on(t.repoName, t.status),
    index("idx_review_requests_pending").on(t.status, t.requestedFrom),
  ],
);

/**
 * A question the supervisor or an agent cannot answer alone — it is posted
 * to the repo's feed, blocks the lane, and is answered by the operator.
 * Once answered, a `question_answered` wake resumes the lane. The whole
 * flow is fact-anchored: ask → block → answer → wake → resume.
 */
export const questions = sqliteTable(
  "questions",
  {
    id: text("id").primaryKey(),
    repoName: text("repo_name").notNull(),
    taskId: text("task_id"),
    changeId: text("change_id"),
    runId: text("run_id"),
    /** Who asked (agent id or "supervisor"). */
    agentId: text("agent_id"),
    /** The question in plain language. */
    question: text("question").notNull(),
    /** Suggested answers, JSON array of strings. */
    options: text("options"),
    /** "open" | "answered" | "cancelled". */
    status: text("status").notNull().default("open"),
    /** The operator's answer. */
    answer: text("answer"),
    answeredBy: text("answered_by"),
    answeredAt: integer("answered_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    index("idx_questions_repo").on(t.repoName, t.createdAt),
    index("idx_questions_status").on(t.status, t.repoName),
  ],
);

/**
 * A cothink session — one operator↔Thinker thread (P2 sessions).
 *
 * The transcript itself is durable on the Thinker side (DO storage keyed by
 * session id); this table is only the panel's session list: who owns the
 * thread, its title (auto-set from the first message), and recency for
 * ordering. Ownership is `actor_key` — sessions never cross actors.
 */
export const cothinkSessions = sqliteTable(
  "cothink_sessions",
  {
    /** Thread id, "cs_" + random — also the Thinker DO name. */
    id: text("id").primaryKey(),
    /** Owner: "user:<uuid>" | "agent:<uuid>" | "admin" | "supervisor". */
    actorKey: text("actor_key").notNull(),
    /** Display title; "" until the first successful message titles it. */
    title: text("title").notNull().default(""),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [index("idx_cothink_sessions_actor").on(t.actorKey, t.updatedAt)],
);