import type {
  ContextRow,
  CoordinatorEvent,
  CoordinatorStats,
  GrantOutcome,
  RepoCoordinator,
} from "./coordinator";
import type { Intent, Lease } from "@genthub/contracts";

/**
 * Structural client interface for the per-repo coordinator Durable Object.
 *
 * We type the stub with an explicit interface (rather than the RPC-mapped
 * `DurableObjectStub<RepoCoordinator>`) because the coordinator's event
 * `detail` field is arbitrary JSON (`unknown`), which the RPC type mapper
 * rejects as non-serializable and degrades to `never`.
 */
export interface CoordinatorClient {
  grantIntent(intent: Intent, repoName: string): Promise<GrantOutcome>;
  release(changeId: string): Promise<boolean>;
  listActive(): Promise<Lease[]>;
  leaseFor(changeId: string): Promise<Lease | null>;
  stats(): Promise<CoordinatorStats>;
  recentEvents(limit?: number): Promise<CoordinatorEvent[]>;
  /** Record a coarse milestone activity ping on the repo's live bus. */
  recordActivity(input: {
    changeId?: string;
    agentId?: string;
    repoName: string;
    type: string;
    message?: string;
  }): Promise<void>;
  /** Record a managed-run milestone (`run.*`) on the repo's live bus. */
  recordRun(input: {
    type: string;
    repoName: string;
    runId: string;
    taskId: string;
    agentId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void>;
  /**
   * Record a review milestone (`review.recorded`) or an uncoordinated push
   * (`push.observed`) on the repo's live bus.
   */
  recordReview(input: {
    type?: string;
    changeId?: string;
    repoName: string;
    agentId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void>;
  /** Open the repo's live event feed (WebSocket upgrade or SSE fallback). */
  fetch(request: Request): Promise<Response>;
  /**
   * Run all due work now: expire leases, fire due deadlines, deliver
   * pending wakes, re-sync the single timer. The DO alarm's body, also
   * callable directly (tests, operator nudge) — due-by-fact only.
   */
  processDueWork(): Promise<void>;
  /** Current living-context rows (origin, plan, decisions, lessons) — DO memory, never D1. */
  currentContext(): Promise<ContextRow[]>;
  /** Upsert one context row; the coordinator supersedes stale entries in place. */
  upsertContext(input: { key: string; value: string; updatedBy?: string }): Promise<ContextRow>;
  /**
   * Arm a fact-anchored timer (tests + the one-shot bootstrap for facts
   * that predate the event pipeline). Earliest due date wins on re-arm.
   */
  armDeadline(input: {
    kind: "review_aging" | "change_unpromoted" | "task_stalled";
    entityKey: string;
    repoName: string;
    detail?: Record<string, unknown>;
    dueAt?: number;
  }): Promise<{ armed: boolean; dueAt: number }>;
  /** Record that a question was answered — delivers the `question_answered`
   * wake immediately so the supervisor resumes the lane. */
  recordQuestion(input: {
    questionId: string;
    repoName: string;
    agentId?: string;
    changeId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void>;
}

/**
 * Resolve the per-repo coordinator stub.
 *
 * A Durable Object name is derived from the repo name, so every request about
 * `repoName` lands on the same single-threaded authority — no locks needed.
 */
export function coordinatorFor(env: Env, repoName: string): CoordinatorClient {
  const ns = env.COORDINATOR as unknown as DurableObjectNamespace<RepoCoordinator>;
  return ns.get(ns.idFromName(repoName)) as unknown as CoordinatorClient;
}
