/**
 * Genthub domain contracts — the shared type system across every package.
 *
 * These are the "single source of truth" for the invitation model:
 * agents declare INTENT → coordinator grants LEASE → agents push CHANGES.
 */

// ---------------------------------------------------------------------------
// Scope — the code regions an agent claims it will touch.
// ---------------------------------------------------------------------------

export type ScopeMode = "exclusive" | "shared";

/** A contiguous region inside a file (character or line offsets). */
export interface RegionScope {
  file: string;
  start?: number;
  end?: number;
}

export interface Scope {
  /** Path prefixes/globs, e.g. "src/auth/", "src/auth/session.ts" */
  paths?: string[];
  /** Symbol-qualified, e.g. "src/auth/session.ts#refreshToken" */
  symbols?: string[];
  /** Explicit regions for fine-grained claims. */
  regions?: RegionScope[];
  mode: ScopeMode;
}

// ---------------------------------------------------------------------------
// Intent — the declared claim.
// ---------------------------------------------------------------------------

export interface Intent {
  changeId: string;
  agentId: string;
  taskId: string;
  scope: Scope;
  /** Agent-readable description of what work the intent covers. */
  text: string;
  /** Lease lifetime; expired intents are reclaimed automatically. */
  ttlMs: number;
}

// ---------------------------------------------------------------------------
// Lease — a granted claim.
// ---------------------------------------------------------------------------

export interface Lease {
  id: string;
  changeId: string;
  agentId: string;
  repoName: string;
  scope: Scope;
  grantedAt: number;
  expiresAt: number;
}

// ---------------------------------------------------------------------------
// Change — the unit of agent work.
// ---------------------------------------------------------------------------

export type ChangeStatus =
  | "declared" // intent registered, lease not yet granted
  | "leased" // lease granted, agent working in isolated repo
  | "pushed" // agent pushed to its Artifacts repo
  | "validated" // diff-vs-head check passed
  | "merged" // reintegrated onto staging/main
  | "conflicted" // overlap detected at validation; awaiting resolution
  | "abandoned"; // lease expired or agent failed

export interface Change {
  id: string;
  taskId: string;
  agentId: string;
  repoName: string;
  branch: string;
  intent: string;
  scope: Scope;
  status: ChangeStatus;
  headCommit?: string;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Task — a unit of work an agent (or agent team) is dispatched to do.
// ---------------------------------------------------------------------------

export type TaskStatus = "pending" | "in_progress" | "blocked" | "done" | "failed" | "cancelled";

export interface Task {
  id: string;
  goal: string;
  baselineRepo?: string;
  baselineCommit?: string;
  status: TaskStatus;
  /** The agent (or agent team) currently dispatched to this task. */
  assigneeAgentId?: string;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Agent — identity + reputation.
// ---------------------------------------------------------------------------

export interface Agent {
  id: string;
  name: string;
  trustTier: 0 | 1 | 2 | 3;
  /**
   * Path prefixes this agent's credential is permitted to declare work in — the
   * agent's lane ("what it can do"). Empty/undefined means the whole repo.
   * Enforced at declare time, so a credential cannot reach beyond its lane.
   */
  allowedScopes?: string[];
  /** Non-secret display label for a configured credential, or null/undefined. */
  tokenPrefix?: string | null;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Activity — the high-frequency layer of agent work, under coordination.
// ---------------------------------------------------------------------------

/** Broad category for a recorded activity entry. */
export type ActivityKind = "change" | "task" | "agent";

/** Well-known activity step types (free-form strings are allowed too). */
export type ActivityType =
  | "claimed"
  | "cloned"
  | "editing"
  | "tests"
  | "commit"
  | "pushed"
  | "blocked"
  | "note";

export interface Activity {
  id: string;
  repoName: string | null;
  changeId: string | null;
  agentId: string | null;
  kind: ActivityKind;
  type: string;
  message: string | null;
  detail: unknown;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Artifacts helper types.
// ---------------------------------------------------------------------------

export type RepoAccess = "read" | "write";

export interface RepoRef {
  name: string;
  remote: string;
  defaultBranch: string;
}

export type LeaseDecision =
  | { allowed: true; leaseId?: string }
  | { allowed: false; holders: string[]; reason: "exclusive-overlap" | "scope-overlap" };