/**
 * Hand-written types mirroring the API's OpenAPI schemas.
 * Kept intentionally small and dependency-free; the API is the source of truth
 * (see GET /v1/openapi.json). These are the *read* shapes the console consumes.
 */

export type ScopeMode = "exclusive" | "shared";

export interface RegionScope {
  file: string;
  start?: number;
  end?: number;
}

export interface Scope {
  paths?: string[];
  symbols?: string[];
  regions?: RegionScope[];
  mode: ScopeMode;
}

export interface RepoSummary {
  id?: string;
  name: string;
  description?: string | null;
  defaultBranch?: string;
  createdAt?: string;
  updatedAt?: string;
  lastPushAt?: string | null;
  readOnly?: boolean;
  status?: string;
  jurisdiction?: string;
  remote?: string;
}

export interface Task {
  id: string;
  goal: string;
  baselineRepo: string | null;
  baselineCommit: string | null;
  status: string;
  /** Agent this task is assigned to, if any. */
  assigneeAgentId?: string | null;
  createdAt: number;
}

/** One managed run: a dispatch of a task to the runner, tracked to completion. */
export interface Run {
  id: string;
  taskId: string;
  repoName: string;
  /** The run's own fork of the repo — clone/push happen only here (fork-per-run). */
  forkRepo?: string | null;
  agentId?: string | null;
  status: string;
  /** Durable Workflow instance id driving the run. */
  workflowId?: string | null;
  /** The change the run declared and merged. */
  changeId?: string | null;
  goal: string;
  input?: string | null;
  result?: string | null;
  error?: string | null;
  createdAt: number;
  startedAt?: number | null;
  finishedAt?: number | null;
}

export interface Change {
  id: string;
  taskId: string;
  agentId: string;
  repoName: string;
  /** The fork this change was declared against (fork-per-run), null = shared-repo flow. */
  forkRepo?: string | null;
  branch: string;
  intent: string;
  scope: Scope;
  status: string;
  headCommit?: string | null;
  createdAt: number;
}

export interface Lease {
  id: string;
  changeId: string;
  agentId: string;
  repoName: string;
  scope: Scope;
  grantedAt: number;
  expiresAt: number;
}

export interface CoordinatorStats {
  active: number;
  granted: number;
  denied: number;
  expired: number;
}

export interface LeaseList {
  repo: string;
  activeCount: number;
  conflicted: number;
  stats: CoordinatorStats;
  leases: Lease[];
}

export interface CoordinatorEvent {
  seq: number;
  type: string;
  changeId: string | null;
  agentId: string | null;
  repoName: string | null;
  detail: unknown;
  createdAt: number;
}

export interface LeaseEvents {
  repo: string;
  events: CoordinatorEvent[];
}

export interface Agent {
  id: string;
  name: string;
  trustTier: number;
  /** Path prefixes the agent may declare work in. Empty = whole repo. */
  allowedScopes?: string[];
  /** First bytes of the agent's token, for recognition (the secret is never returned). */
  tokenPrefix?: string | null;
  createdAt: number;
}

export type ActivityKind = "change" | "task" | "agent";

/**
 * A single step in the high-frequency work log, the layer *under* coordination.
 * Coarse milestones also arrive live on the WebSocket bus.
 */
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

export interface Health {
  ok: boolean;
  service: string;
  version: string;
  time: number;
}

/** ── Content read surface (repo code view) ──────────────────────────────── */

export interface RepoInfo {
  id: string;
  name: string;
  description: string | null;
  defaultBranch: string;
  createdAt: string;
  updatedAt: string;
  lastPushAt: string | null;
  source: string | null;
  readOnly: boolean;
  remote: string;
}

export type TreeEntryType = "tree" | "blob" | "symlink" | "gitlink" | "exec";

export interface TreeEntry {
  name: string;
  path: string;
  type: TreeEntryType;
  mode: string;
  hash: string;
}

export interface RepoTree {
  repo: string;
  ref: string;
  resolvedCommit: string;
  path: string;
  commit: { hash: string; message: string; committedAt: number };
  entries: TreeEntry[];
}

export interface RepoBlob {
  repo: string;
  ref: string;
  path: string;
  size: number;
  mime: string;
  binary: boolean;
  truncated: boolean;
  content: string | null;
}

export interface RepoCommit {
  hash: string;
  treeHash: string;
  message: string;
  author: { name: string; email: string };
  committedAt: number;
  parents: string[];
}

export interface RepoHistory {
  repo: string;
  ref: string;
  commits: RepoCommit[];
}

export type RepoChangeStatus = "added" | "removed" | "modified";

export interface RepoChange {
  path: string;
  status: RepoChangeStatus;
}

/** A single commit plus its file-level diff against its first parent. */
export interface RepoCommitDetail {
  repo: string;
  commit: RepoCommit;
  /** First parent commit hash, or null for a root commit. */
  parent: string | null;
  changes: RepoChange[];
}

/** Flat, recursive path listing for the repo file finder. */
export interface RepoEntry {
  path: string;
  type: TreeEntryType;
}

export interface RepoEntries {
  repo: string;
  ref: string;
  resolvedCommit: string;
  truncated: boolean;
  entries: RepoEntry[];
}

/** A branch and the commit it currently points at. */
export interface RepoBranch {
  name: string;
  hash: string;
}

/** Branches of a repo, from the Git ref advertisement (`git ls-remote`). */
export interface RepoBranches {
  repo: string;
  defaultBranch: string;
  head: string | null;
  branches: RepoBranch[];
}

/** ── Write surface (mutations) ──────────────────────────────────────────── */

export interface MintedRepo {
  name: string;
  remote: string;
  defaultBranch: string;
  token: string;
}

export interface MintedToken {
  repo: string;
  scope: "read" | "write";
  ttlSeconds: number;
  token: string;
  expiresAt: string;
}

export interface LeaseToken {
  changeId: string;
  repo: string;
  scope: "write";
  ttlSeconds: number;
  token: string;
  expiresAt: string;
  leaseExpiresAt: number;
}

/** A freshly minted agent credential, returned once with its display prefix. */
export interface MintedAgentToken {
  token: string;
  prefix: string;
  agent: Agent;
}

export interface ReviewSignals {
  tier: number;
  kind: string;
  verdict: string;
  changedFiles: number;
  inScope: number;
  outOfScope: string[];
  verifiable: boolean;
}

export interface Review {
  id: string;
  changeId: string;
  tier: number;
  verdict: string;
  signals: ReviewSignals;
  createdAt: number;
}

export interface PushValidation {
  verified: boolean;
  source: "declared" | "artifacts";
  changedPaths: string[];
  inScope: string[];
  outOfScope: string[];
}

export interface PushResult {
  change: { id: string; status: string; headCommit: string | null; scope: Scope };
  validation: PushValidation;
  review: Review;
}

export interface DeclaredChange {
  change: { id: string; status: string; scope: Scope };
  lease: Lease;
}

export interface PromoteResult {
  change: { id: string; status: string; ref: string; mergeCommit: string | null };
  mergeCommit: string | null;
}

/** GET /settings/model — the platform model configuration (BYOK). */
export interface ModelSettings {
  mode: "custom" | "workers-ai";
  baseUrl: string | null;
  model: string | null;
  providerLabel: string | null;
  /** Whether a provider key is stored — the key itself is never returned. */
  apiKeySet: boolean;
  aiModel: string;
  updatedAt: number | null;
}

/** PUT /settings/model — the write shape (key omitted = keep, "" = clear). */
export interface ModelSettingsInput {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  providerLabel?: string;
  aiModel?: string;
}

/** A second-party review request on a change (Phase 3). */
export interface ReviewRequest {
  id: string;
  changeId: string;
  repoName: string;
  requestedBy: string;
  requestedFrom: string | null;
  status: "pending" | "approved" | "rejected";
  respondedBy: string | null;
  reason: string | null;
  createdAt: number;
  respondedAt: number | null;
}

/** Supervisor (Thinker) connection — hosted-Thinker bridge or worker env. */
export interface SupervisorSettings {
  connected: boolean;
  thinkerUrl: string | null;
  bridgeTokenSet: boolean;
  source: "settings" | "env" | null;
  updatedAt: number | null;
}

/** One persisted operator↔Thinker turn (replayed from the Thinker). */
export interface CothinkTurn {
  role: "user" | "thinker";
  text: string;
  at: number;
}

/** One cothink session (thread) — the panel's session history row. */
export interface CothinkSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}
