import { DurableObject } from "cloudflare:workers";
import type { Intent, Lease, Scope } from "@genthub/contracts";
import { canonicalScope, leaseDecision } from "@genthub/core";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { and, asc, count, desc, eq, gt, lte, min, sql } from "drizzle-orm";
import {
  coordinatorEvents,
  contextRows,
  coordinatorSchema,
  counters,
  deadlines,
  leases,
  wakes,
} from "./coordinator.schema";
import { settingsService } from "../settings/settings.service";

/**
 * RepoCoordinator — the heart of genthub's coordination layer (Phase 1).
 *
 * One instance per repository (`idFromName(repoName)`). It is the single
 * authority on *who may touch which code region right now*.
 *
 * Why a Durable Object:
 * - Durable Objects are single-threaded and input-gated: requests to one object
 *   are serialized. So "read active leases → decide → persist lease" is atomic
 *   with no locks, no races, no distributed consensus (G8).
 * - `ctx.storage.transactionSync` + Durable Object SQLite give us real SQL
 *   transactions over the per-repo registry.
 * - Queries go through drizzle-orm/durable-sqlite (synchronous), matching the
 *   D1 layer in src/db/schema.ts.
 *
 * Invitation model (see SPEC.md / contracts):
 *   agent declares INTENT → coordinator grants LEASE (scoped, TTL'd) → agent pushes CHANGE
 *
 * The overlap predicate itself lives in @genthub/core (pure, shared with push
 * validation) so the same rules run at both "predict" and "verify" time.
 */

export type DenyReason = "exclusive-overlap" | "scope-overlap";

export interface GrantOutcome {
  allowed: boolean;
  lease?: Lease;
  /** Agents currently holding the overlapping region (on denial). */
  holders?: string[];
  reason?: DenyReason;
  /** When a blocking lease frees up (earliest holder expiry), if denied. */
  retryAfter?: number;
}

export interface CoordinatorStats {
  active: number;
  granted: number;
  denied: number;
  expired: number;
  /** Wakeups queued for the Thinker that have not been delivered yet. */
  wakesPending: number;
  /** Wakeups that exhausted their retry budget (each also on the live bus). */
  wakesAbandoned: number;
  /** Fact-anchored timers currently armed for this repo. */
  deadlinesActive: number;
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

/** One living-context row (SPEC §18.1) — coordinator DO memory, never D1. */
export interface ContextRow {
  key: string;
  value: string;
  updatedBy: string;
  updatedAt: number;
}

/** Floor/ceiling for lease TTL so a client can neither hog nor thrash a region. */
const MIN_TTL_MS = 5_000;
const MAX_TTL_MS = 60 * 60 * 1000;

function clampTtl(ttlMs: number | undefined): number {
  if (!Number.isFinite(ttlMs)) return 60_000;
  return Math.min(Math.max(ttlMs as number, MIN_TTL_MS), MAX_TTL_MS);
}

// ---------------------------------------------------------------------------
// Wake classification — the fact → attention contract (pure, unit-tested).
//
// Every wakeup traces to a recorded fact. Immediate wakes ride the event
// itself; "nobody finished the job" cases ride a fact-anchored deadline
// armed in the same transaction. Nothing polls: the DO alarm fires exactly
// when a specific fact has waited too long, and the Thinker guards entity
// state before spending a model call, so late or duplicate deliveries are
// harmless (at-least-once end to end).
// ---------------------------------------------------------------------------

/** Escalation ladder for "pending too long" facts: re-arm until exhausted. */
export const DEADLINE_POLICY = {
  /** A second-party review nobody answers: nag the lane, then the boss. */
  review_aging: { intervalMs: 4 * 60 * 60 * 1000, maxFires: 3 },
  /** A good diff (approved or run-done) nobody landed: route it or drop it. */
  change_unpromoted: { intervalMs: 30 * 60 * 1000, maxFires: 3 },
  /** A blocked/failed task with no live run: re-plan it. */
  task_stalled: { intervalMs: 60 * 60 * 1000, maxFires: 3 },
} as const;
export type DeadlineKind = keyof typeof DEADLINE_POLICY;

/** Retry schedule for a wake the Thinker did not accept (or was down). */
export const WAKE_RETRY_MS = [30_000, 120_000, 600_000, 1_800_000, 3_600_000] as const;
export const MAX_WAKE_ATTEMPTS = WAKE_RETRY_MS.length + 1;

export interface WakeDraft {
  /** Idempotency key the Thinker dedupes on (`evt:<event seq>`). */
  key: string;
  kind: string;
  repoName: string;
  entityKey: string;
  detail: Record<string, unknown>;
}

export interface Classification {
  wakes: WakeDraft[];
  arm: Array<{ kind: DeadlineKind; entityKey: string; repoName: string; detail: Record<string, unknown> }>;
  cancel: Array<{ kind: DeadlineKind; entityKey: string }>;
}

/**
 * Map one recorded coordinator event to its follow-up work. Pure so the
 * whole policy is pinned by tests without a Durable Object in the loop.
 * Wake kinds are routed by the Thinker: lane-local facts poke the repo's
 * lead; boss facts (nothing landed, task stalled) also run a supervisor
 * turn. `deadline.*` events are classified here as a no-op — their wake
 * is inserted when the deadline fires, not when it is armed.
 */
export function classifyEvent(
  type: string,
  p: { changeId?: string; agentId?: string; repoName?: string; detail?: unknown },
  seq: number,
): Classification {
  const out: Classification = { wakes: [], arm: [], cancel: [] };
  const repoName = p.repoName ?? "";
  const detail = (p.detail ?? {}) as Record<string, unknown>;
  const wake = (kind: string, entityKey: string, d: Record<string, unknown>) => {
    if (!repoName || !entityKey) return;
    out.wakes.push({ key: `evt:${seq}`, kind, repoName, entityKey, detail: d });
  };
  const arm = (kind: DeadlineKind, entityKey: string, d: Record<string, unknown>) => {
    if (!repoName || !entityKey) return;
    out.arm.push({ kind, entityKey, repoName, detail: d });
  };
  const cancel = (kind: DeadlineKind, entityKey: string) => {
    if (!entityKey) return;
    out.cancel.push({ kind, entityKey });
  };

  switch (type) {
    case "run.failed": {
      const runId = String(detail.runId ?? "");
      const taskId = String(detail.taskId ?? "");
      wake("run_failed", runId, { runId, taskId, error: detail.error ?? null });
      arm("task_stalled", taskId, { taskId, runId });
      break;
    }
    case "run.finished": {
      const runId = String(detail.runId ?? "");
      const taskId = String(detail.taskId ?? "");
      const changeId = detail.changeId ? String(detail.changeId) : null;
      const status = String(detail.status ?? "failed");
      if (status === "done") {
        cancel("task_stalled", taskId);
        if (changeId) {
          // Ran green and never landed: the deadline, not an immediate
          // wake — the lane just reported success, give it room first.
          if (detail.merge) cancel("change_unpromoted", changeId);
          else arm("change_unpromoted", changeId, { changeId, runId, taskId, cause: "run_done_never_landed" });
        }
      } else if (status === "blocked") {
        wake("run_blocked", runId, { runId, taskId, changeId });
        arm("task_stalled", taskId, { taskId, runId });
      } else {
        wake("run_failed", runId, { runId, taskId, error: detail.error ?? null });
        arm("task_stalled", taskId, { taskId, runId });
      }
      break;
    }
    case "review.requested": {
      const changeId = p.changeId ?? "";
      wake("review_requested", changeId, { changeId, requestedFrom: detail.requestedFrom ?? null });
      arm("review_aging", changeId, { changeId });
      break;
    }
    case "review.responded": {
      const changeId = p.changeId ?? "";
      cancel("review_aging", changeId);
      if (detail.verdict === "approved") {
        // Now landable — nobody's job to notice except a deadline.
        arm("change_unpromoted", changeId, { changeId, cause: "approved_never_promoted" });
      } else {
        wake("review_rejected", changeId, { changeId, reason: detail.reason ?? null });
      }
      break;
    }
    case "lease.expired": {
      wake("lease_expired", p.changeId ?? "", { changeId: p.changeId ?? null, agentId: p.agentId ?? null });
      break;
    }
    case "lease.released": {
      // Merged or abandoned — either way the promote/aging ladders stop.
      cancel("change_unpromoted", p.changeId ?? "");
      cancel("review_aging", p.changeId ?? "");
      break;
    }
    case "question.answered": {
      const questionId = String(detail.questionId ?? "");
      wake("question_answered", questionId, {
        questionId,
        taskId: detail.taskId ?? null,
        changeId: detail.changeId ?? null,
        answer: detail.answer ?? null,
      });
      break;
    }
  }
  return out;
}

export class RepoCoordinator extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase<typeof coordinatorSchema>;

  // Live stream state. WebSocket subscribers are owned by the runtime
  // (`ctx.getWebSockets()`); `clients` here are the Server-Sent Events fallback
  // controllers. `pending` buffers events recorded *inside* a transaction so we
  // only push them once the transaction commits.
  private readonly encoder = new TextEncoder();
  private readonly clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private pending: CoordinatorEvent[] = [];
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema: coordinatorSchema });
    // Answer an application-level "ping" with "pong" without waking the object.
    // This keeps hibernating WebSocket clients alive at zero duration cost.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    ctx.blockConcurrencyWhile(async () => {
      this.migrate();
    });
  }

  /** Idempotent schema for the per-repo coordination registry. */
  private migrate(): void {
    this.db.run(sql`
      CREATE TABLE IF NOT EXISTS leases (
        id TEXT PRIMARY KEY,
        change_id TEXT NOT NULL UNIQUE,
        agent_id TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        scope TEXT NOT NULL,
        mode TEXT NOT NULL,
        granted_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active'
      );
    `);
    this.db.run(
      sql`CREATE INDEX IF NOT EXISTS idx_leases_active ON leases(status, expires_at);`,
    );
    this.db.run(sql`
      CREATE TABLE IF NOT EXISTS counters (
        name TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
    `);
    this.db.run(sql`
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        change_id TEXT,
        agent_id TEXT,
        repo_name TEXT,
        detail TEXT,
        created_at INTEGER NOT NULL
      );
    `);
    // Living batch context (SPEC §18.1): origin, plan, decisions, lessons.
    // Superseded in place — this is memory, not an audit log.
    this.db.run(sql`
      CREATE TABLE IF NOT EXISTS context (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    // Fact-anchored timers + the wakeup outbox for the Thinker.
    this.db.run(sql`
      CREATE TABLE IF NOT EXISTS deadlines (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        detail TEXT,
        due_at INTEGER NOT NULL,
        interval_ms INTEGER NOT NULL,
        fired_count INTEGER NOT NULL DEFAULT 0,
        max_fires INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL
      );
    `);
    this.db.run(sql`CREATE INDEX IF NOT EXISTS idx_deadlines_due ON deadlines(status, due_at);`);
    this.db.run(sql`
      CREATE TABLE IF NOT EXISTS wakes (
        key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        detail TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        deliver_by INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
    `);
    this.db.run(sql`CREATE INDEX IF NOT EXISTS idx_wakes_pending ON wakes(status, deliver_by);`);
  }

  // -------------------------------------------------------------------------
  // Core: acquire a lease (atomic).
  // -------------------------------------------------------------------------

  /**
   * Attempt to grant a lease for an intent. Serialized by the DO runtime, so
   * concurrent callers can never both win the same region.
   */
  async grantIntent(intent: Intent, repoName: string): Promise<GrantOutcome> {
    const now = Date.now();
    const scope = canonicalScope(intent.scope);
    const ttlMs = clampTtl(intent.ttlMs);
    const expiresAt = now + ttlMs;

    const outcome = this.ctx.storage.transactionSync<GrantOutcome>(() => {
      this.expireLeases(now);

      const active = this.activeLeases();
      const decision = leaseDecision(active, scope);

      if (!decision.allowed) {
        this.bump("denied");
        this.record("lease.denied", {
          changeId: intent.changeId,
          agentId: intent.agentId,
          repoName,
          detail: { holders: decision.holders, reason: decision.reason },
          now,
        });
        const blocking = active.filter(
          (l) => decision.holders?.includes(l.agentId) ?? false,
        );
        const retryAfter = blocking.length
          ? Math.min(...blocking.map((l) => l.expiresAt))
          : undefined;
        return {
          allowed: false,
          holders: decision.holders,
          reason: decision.reason,
          retryAfter,
        };
      }

      // Idempotent re-declaration: drop any lease this change already held.
      this.releaseChange(intent.changeId, now, "released");

      const leaseId = crypto.randomUUID();
      this.db
        .insert(leases)
        .values({
          id: leaseId,
          changeId: intent.changeId,
          agentId: intent.agentId,
          repoName,
          scope: JSON.stringify(scope),
          mode: scope.mode,
          grantedAt: now,
          expiresAt,
          status: "active",
        })
        .run();
      this.bump("granted");
      this.record("lease.granted", {
        changeId: intent.changeId,
        agentId: intent.agentId,
        repoName,
        detail: { scope, expiresAt },
        now,
      });

      const lease: Lease = {
        id: leaseId,
        changeId: intent.changeId,
        agentId: intent.agentId,
        repoName,
        scope,
        grantedAt: now,
        expiresAt,
      };
      return { allowed: true, lease };
    });

    // Alarm is best-effort proactive reclamation; expiry is also enforced
    // lazily on every read, so correctness never depends on the alarm firing.
    this.flush();
    if (outcome.allowed) await this.syncAlarm();
    return outcome;
  }

  /** Explicitly release a lease (agent finished / abandoned). */
  async release(changeId: string): Promise<boolean> {
    const now = Date.now();
    const released = this.ctx.storage.transactionSync(() =>
      this.releaseChange(changeId, now, "released"),
    );
    this.flush();
    await this.syncAlarm();
    return released;
  }

  /** Active leases for this repo, expired ones already pruned. */
  async listActive(): Promise<Lease[]> {
    const now = Date.now();
    const active = this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
      return this.activeLeases();
    });
    this.flush();
    return active;
  }

  /** The current active lease held by a change, if any. */
  async leaseFor(changeId: string): Promise<Lease | null> {
    const now = Date.now();
    const lease = this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
      const row = this.db
        .select()
        .from(leases)
        .where(and(eq(leases.changeId, changeId), eq(leases.status, "active")))
        .get();
      return row ? rowToLease(row) : null;
    });
    this.flush();
    return lease;
  }

  /** Counters for the dashboard ("conflicts prevented" headline). */
  async stats(): Promise<CoordinatorStats> {
    const now = Date.now();
    const stats = this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
      const activeRow = this.db
        .select({ n: count() })
        .from(leases)
        .where(eq(leases.status, "active"))
        .get();
      const pendingWakes = this.db
        .select({ n: count() })
        .from(wakes)
        .where(eq(wakes.status, "pending"))
        .get();
      const abandonedWakes = this.db
        .select({ n: count() })
        .from(wakes)
        .where(eq(wakes.status, "abandoned"))
        .get();
      const activeDeadlines = this.db
        .select({ n: count() })
        .from(deadlines)
        .where(eq(deadlines.status, "active"))
        .get();
      return {
        active: activeRow?.n ?? 0,
        granted: this.counter("granted"),
        denied: this.counter("denied"),
        expired: this.counter("expired"),
        wakesPending: pendingWakes?.n ?? 0,
        wakesAbandoned: abandonedWakes?.n ?? 0,
        deadlinesActive: activeDeadlines?.n ?? 0,
      };
    });
    this.flush();
    return stats;
  }

  /** Recent coordination events (newest first) for the live stream. */
  async recentEvents(limit = 50): Promise<CoordinatorEvent[]> {
    const capped = Math.min(Math.max(limit, 1), 200);
    const rows = this.db
      .select()
      .from(coordinatorEvents)
      .orderBy(desc(coordinatorEvents.seq))
      .limit(capped)
      .all();
    return rows.map((r) => ({
      seq: r.seq,
      type: r.type,
      changeId: r.changeId,
      agentId: r.agentId,
      repoName: r.repoName,
      detail: r.detail ? JSON.parse(r.detail) : null,
      createdAt: r.createdAt,
    }));
  }

  /**
   * Record a *milestone* activity ping on the repo's live bus. Detailed,
   * high-frequency work steps live in D1 (the `activity` table); this is only
   * for the coarse "something happened" events the dashboard streams, so one
   * activity POST costs a single DO transaction rather than pinning the object.
   */
  async recordActivity(input: {
    changeId?: string;
    agentId?: string;
    repoName: string;
    type: string;
    message?: string;
  }): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.record("change.activity", {
        changeId: input.changeId,
        agentId: input.agentId,
        repoName: input.repoName,
        detail: { type: input.type, message: input.message ?? null },
        now,
      });
    });
    this.flush();
  }

  /**
   * Record a managed-run milestone (`run.started`, `run.finished`, `run.failed`,
   * `run.step`) on the repo's live bus. Run events are task-scoped rather than
   * change-scoped, so the run/task ids ride in `detail`.
   */
  async recordRun(input: {
    type: string;
    repoName: string;
    runId: string;
    taskId: string;
    agentId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.record(input.type, {
        agentId: input.agentId,
        repoName: input.repoName,
        detail: { runId: input.runId, taskId: input.taskId, ...(input.detail ?? {}) },
        now,
      });
    });
    this.flush();
    // Run facts are attention facts: try the wake now; a failure schedules
    // its own retry via the alarm (deliverSafely never breaks the caller).
    await this.deliverSafely();
    await this.syncAlarm();
  }

  /**
   * Record a review milestone (`review.recorded`) or an uncoordinated push
   * (`push.observed`) on the repo's live bus. Unlike `recordRun`, these are
   * change-scoped when a matching change exists; an uncoordinated push has no
   * change, so its ref/commit ride in `detail` instead.
   */
  async recordReview(input: {
    type?: string;
    changeId?: string;
    repoName: string;
    agentId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.record(input.type ?? "review.recorded", {
        changeId: input.changeId,
        agentId: input.agentId,
        repoName: input.repoName,
        detail: input.detail,
        now,
      });
    });
    this.flush();
    // Reviews are attention facts (requested / rejected / approved-but-
    // unlanded): deliver the wake now, retry via the alarm on failure.
    await this.deliverSafely();
    await this.syncAlarm();
  }

  /**
   * Record that a question was answered — an attention fact. Delivers the
   * `question_answered` wake immediately so the supervisor resumes the
   * lane, retried via the alarm on failure.
   */
  async recordQuestion(input: {
    questionId: string;
    repoName: string;
    agentId?: string;
    changeId?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.record("question.answered", {
        changeId: input.changeId ?? undefined,
        agentId: input.agentId ?? undefined,
        repoName: input.repoName,
        detail: input.detail,
        now,
      });
    });
    this.flush();
    await this.deliverSafely();
    await this.syncAlarm();
  }

  /**
   * Arm a fact-anchored timer directly (RPC). Used by tests and the
   * one-shot bootstrap for facts that predate this pipeline: the same
   * coalescing rules as event-driven arming (earliest due wins).
   */
  async armDeadline(input: {
    kind: DeadlineKind;
    entityKey: string;
    repoName: string;
    detail?: Record<string, unknown>;
    dueAt?: number;
  }): Promise<{ armed: boolean; dueAt: number }> {
    const policy = DEADLINE_POLICY[input.kind];
    if (!policy) throw new Error(`unknown deadline kind "${input.kind}"`);
    const now = Date.now();
    const dueAt = Math.max(input.dueAt ?? now + policy.intervalMs, now);
    const result = this.ctx.storage.transactionSync(() =>
      this.armDeadlineRow(input.kind, input.entityKey, input.repoName, input.detail ?? {}, dueAt, now),
    );
    await this.syncAlarm();
    return result;
  }

  // -------------------------------------------------------------------------
  // Living context (SPEC §18.1) — coordinator-owned memory, never D1.
  // -------------------------------------------------------------------------

  /**
   * The current living-context rows for this repo (origin, plan, decisions,
   * lessons). Dispatch snapshots these into the runner request; MCP's
   * `genthub_show_context` reads the same rows — one context for everyone.
   */
  async currentContext(): Promise<ContextRow[]> {
    return this.db
      .select()
      .from(contextRows)
      .orderBy(asc(contextRows.key))
      .all()
      .map(rowToContext);
  }

  /**
   * Upsert one context row: the coordinator supersedes stale entries as the
   * batch evolves instead of appending forever. Emits `context.updated` on
   * the live bus so the console shows context moving.
   */
  async upsertContext(input: {
    key: string;
    value: string;
    updatedBy?: string;
  }): Promise<ContextRow> {
    const now = Date.now();
    const updatedBy = input.updatedBy ?? "unknown";
    const row = this.ctx.storage.transactionSync(() => {
      this.db
        .insert(contextRows)
        .values({ key: input.key, value: input.value, updatedBy, updatedAt: now })
        .onConflictDoUpdate({
          target: contextRows.key,
          set: { value: input.value, updatedBy, updatedAt: now },
        })
        .run();
      this.record("context.updated", {
        detail: { key: input.key, updatedBy },
        now,
      });
      return this.db
        .select()
        .from(contextRows)
        .where(eq(contextRows.key, input.key))
        .get();
    });
    this.flush();
    if (!row) throw new Error(`context row ${input.key} missing after upsert`);
    return rowToContext(row);
  }

  // -------------------------------------------------------------------------
  // Live stream — Server-Sent Events.
  // -------------------------------------------------------------------------

  /**
   * HTTP entrypoint for the Durable Object. It serves the repo's live event feed
   * over a **hibernatable WebSocket** when the client sends `Upgrade: websocket`,
   * and falls back to **Server-Sent Events** otherwise.
   *
   * Why WebSockets first: `ctx.acceptWebSocket()` lets the runtime evict this
   * object from memory while the connection stays open, so an idle console costs
   * nothing (see Cloudflare's "Use WebSockets" best practice). SSE cannot
   * hibernate — an open stream pins the object — so it is only the fallback.
   *
   * Durable Object RPC can't carry a streaming/upgrade body, so `fetch` is the
   * only way in.
   */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (!url.pathname.endsWith("/stream")) return new Response("not found", { status: 404 });
    const upgrade = request.headers.get("Upgrade");
    if (upgrade?.toLowerCase() === "websocket") return this.openSocket(url);
    return this.stream(url);
  }

  /**
   * Accept a hibernatable WebSocket. The runtime keeps the connection open even
   * while this object is evicted; `webSocketMessage` re-initialises the object
   * on demand. We backfill from the client's cursor before returning, so a
   * client that reconnects (after a deploy or a network blip) loses nothing.
   */
  private openSocket(url: URL): Response {
    const since = Number(url.searchParams.get("since") ?? "0") || 0;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    this.ctx.acceptWebSocket(server);
    // Persist the resume cursor with the connection so it survives hibernation.
    server.serializeAttachment({ since });

    for (const event of this.eventsSince(since)) {
      try {
        server.send(JSON.stringify(event));
      } catch {
        /* client vanished mid-backfill */
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Application-level messages. The runtime answers the literal "ping" via the
   * auto-response registered in the constructor, so it never reaches here; this
   * handler exists for an explicit `{ type: "resume", since }` catch-up request.
   */
  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    try {
      const parsed = JSON.parse(message) as { type?: string; since?: number };
      if (parsed.type === "resume" && typeof parsed.since === "number") {
        for (const event of this.eventsSince(parsed.since)) {
          try {
            ws.send(JSON.stringify(event));
          } catch {
            break;
          }
        }
      }
    } catch {
      /* not JSON — ignore */
    }
  }

  /**
   * Open an SSE stream. Backfills every event after the client's `since` cursor,
   * then pushes new events as they are recorded. Comment heartbeats keep idle
   * intermediaries from closing the connection.
   */
  private stream(url: URL): Response {
    const since = Number(url.searchParams.get("since") ?? "0") || 0;
    const clients = this.clients;
    let ref: ReadableStreamDefaultController<Uint8Array> | null = null;

    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        ref = controller;
        clients.add(controller);
        controller.enqueue(this.encoder.encode("retry: 3000\n\n"));
        controller.enqueue(this.encoder.encode(": connected\n\n"));
        for (const event of this.eventsSince(since)) {
          controller.enqueue(this.encodeEvent(event));
        }
        this.startHeartbeat();
      },
      cancel: () => {
        if (ref) clients.delete(ref);
        if (clients.size === 0) this.stopHeartbeat();
      },
    });

    return new Response(body, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      },
    });
  }

  private encodeEvent(event: CoordinatorEvent): Uint8Array {
    return this.encoder.encode(`data: ${JSON.stringify(event)}\n\n`);
  }

  private eventsSince(since: number): CoordinatorEvent[] {
    const rows = this.db
      .select()
      .from(coordinatorEvents)
      .where(gt(coordinatorEvents.seq, since))
      .orderBy(asc(coordinatorEvents.seq))
      .limit(200)
      .all();
    return rows.map((r) => ({
      seq: r.seq,
      type: r.type,
      changeId: r.changeId,
      agentId: r.agentId,
      repoName: r.repoName,
      detail: r.detail ? JSON.parse(r.detail) : null,
      createdAt: r.createdAt,
    }));
  }

  /** Push events recorded during the last transaction to live subscribers. */
  private flush(): void {
    if (this.pending.length === 0) return;
    const events = this.pending;
    this.pending = [];
    for (const event of events) this.broadcast(event);
  }

  private broadcast(event: CoordinatorEvent): void {
    // Hibernatable WebSockets (preferred transport). `getWebSockets()` returns
    // sockets even across hibernation, so this reaches clients the object was
    // not holding in memory.
    const payload = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        /* socket is closing; the runtime drops it */
      }
    }

    // SSE fallback subscribers (in-memory controllers only).
    if (this.clients.size === 0) return;
    const chunk = this.encodeEvent(event);
    for (const controller of this.clients) {
      try {
        controller.enqueue(chunk);
      } catch {
        this.clients.delete(controller);
      }
    }
  }

  private startHeartbeat(): void {
    if (this.heartbeat !== null) return;
    this.heartbeat = setInterval(() => {
      if (this.clients.size === 0) {
        this.stopHeartbeat();
        return;
      }
      const ping = this.encoder.encode(": ping\n\n");
      for (const controller of this.clients) {
        try {
          controller.enqueue(ping);
        } catch {
          this.clients.delete(controller);
        }
      }
    }, 20_000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== null) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  // -------------------------------------------------------------------------
  // Alarm — reclaim leases from dead agents.
  // -------------------------------------------------------------------------

  /**
   * Run every due piece of repo work in one transaction: expire leases,
   * fire due deadlines, then a delivery pass and a timer re-sync. This IS
   * the DO alarm body; it is also a public RPC so the ladder is directly
   * exercisable (tests, operator nudge) without waiting on wall-clock.
   * Everything it touches is due-by-fact — there is nothing to sweep.
   */
  async processDueWork(): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
      this.fireDueDeadlines(now);
    });
    this.flush();
    await this.deliverSafely();
    await this.syncAlarm();
  }

  async alarm(): Promise<void> {
    await this.processDueWork();
  }

  // -------------------------------------------------------------------------
  // Internals (synchronous; called inside DO transactions).
  // -------------------------------------------------------------------------

  private activeLeases(): Lease[] {
    return this.db
      .select()
      .from(leases)
      .where(eq(leases.status, "active"))
      .all()
      .map(rowToLease);
  }

  private expireLeases(now: number): void {
    const expired = this.db
      .select()
      .from(leases)
      .where(and(eq(leases.status, "active"), lte(leases.expiresAt, now)))
      .all();
    for (const row of expired) {
      this.db.update(leases).set({ status: "expired" }).where(eq(leases.id, row.id)).run();
      this.bump("expired");
      this.record("lease.expired", {
        changeId: row.changeId,
        agentId: row.agentId,
        repoName: row.repoName,
        now,
      });
    }
  }

  private releaseChange(changeId: string, now: number, status: string): boolean {
    const existing = this.db
      .select({ id: leases.id })
      .from(leases)
      .where(and(eq(leases.changeId, changeId), eq(leases.status, "active")))
      .all();
    if (existing.length === 0) return false;
    this.db
      .update(leases)
      .set({ status })
      .where(and(eq(leases.changeId, changeId), eq(leases.status, "active")))
      .run();
    if (status === "released") {
      this.record("lease.released", { changeId, now });
    }
    return true;
  }

  /**
   * The alarm is this repo's single timer: it fires at the earliest of the
   * three fact-anchored needs — a lease expiring, a deadline coming due, a
   * wake retry coming due. Nothing else schedules work, so an idle repo's
   * DO never wakes.
   */
  private async syncAlarm(): Promise<void> {
    const leaseNext =
      this.db
        .select({ next: min(leases.expiresAt) })
        .from(leases)
        .where(eq(leases.status, "active"))
        .get()?.next ?? null;
    const deadlineNext =
      this.db
        .select({ next: min(deadlines.dueAt) })
        .from(deadlines)
        .where(eq(deadlines.status, "active"))
        .get()?.next ?? null;
    const wakeNext =
      this.db
        .select({ next: min(wakes.deliverBy) })
        .from(wakes)
        .where(eq(wakes.status, "pending"))
        .get()?.next ?? null;
    const candidates = [leaseNext, deadlineNext, wakeNext].filter(
      (v): v is number => v !== null,
    );
    if (candidates.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const next = Math.min(...candidates);
    const existing = await this.ctx.storage.getAlarm();
    if (existing === null || next < existing) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  private record(
    type: string,
    p: {
      changeId?: string;
      agentId?: string;
      repoName?: string;
      detail?: unknown;
      now: number;
    },
  ): void {
    const inserted = this.db
      .insert(coordinatorEvents)
      .values({
        type,
        changeId: p.changeId ?? null,
        agentId: p.agentId ?? null,
        repoName: p.repoName ?? null,
        detail: p.detail === undefined ? null : JSON.stringify(p.detail),
        createdAt: p.now,
      })
      .returning({ seq: coordinatorEvents.seq })
      .get();
    const seq = inserted?.seq ?? 0;

    // Queue for the SSE stream; flushed once the enclosing transaction commits.
    this.pending.push({
      seq,
      type,
      changeId: p.changeId ?? null,
      agentId: p.agentId ?? null,
      repoName: p.repoName ?? null,
      detail: p.detail ?? null,
      createdAt: p.now,
    });

    // Fact → attention, in the SAME transaction as the fact: every recorded
    // event gets its wakeup/deadline follow-up, so no code path can record
    // a fact and forget to make it felt. Wakes land in the outbox; deadline
    // arms coalesce (earliest due wins — a timer is never extended).
    const classified = classifyEvent(type, p, seq);
    for (const draft of classified.wakes) this.insertWake(draft, p.now);
    for (const arm of classified.arm) {
      const policy = DEADLINE_POLICY[arm.kind];
      this.armDeadlineRow(arm.kind, arm.entityKey, arm.repoName, arm.detail, p.now + policy.intervalMs, p.now);
    }
    for (const c of classified.cancel) {
      this.db
        .update(deadlines)
        .set({ status: "exhausted" })
        .where(
          and(
            eq(deadlines.kind, c.kind),
            eq(deadlines.entityKey, c.entityKey),
            eq(deadlines.status, "active"),
          ),
        )
        .run();
    }
  }

  /** Insert a wakeup into the outbox (idempotent on its key). */
  private insertWake(
    draft: { key: string; kind: string; repoName: string; entityKey: string; detail: Record<string, unknown> },
    now: number,
  ): void {
    this.db
      .insert(wakes)
      .values({
        key: draft.key,
        kind: draft.kind,
        repoName: draft.repoName,
        entityKey: draft.entityKey,
        detail: JSON.stringify(draft.detail),
        status: "pending",
        deliverBy: now,
        attempts: 0,
        createdAt: now,
      })
      .onConflictDoNothing()
      .run();
  }

  /**
   * Arm (or coalesce) one fact-anchored timer. An existing active timer for
   * the same fact keeps its earlier due date — re-arming never extends a
   * deadline the fact has already earned.
   */
  private armDeadlineRow(
    kind: DeadlineKind,
    entityKey: string,
    repoName: string,
    detail: Record<string, unknown>,
    dueAt: number,
    now: number,
  ): { armed: boolean; dueAt: number } {
    const policy = DEADLINE_POLICY[kind];
    const existing = this.db
      .select()
      .from(deadlines)
      .where(
        and(
          eq(deadlines.kind, kind),
          eq(deadlines.entityKey, entityKey),
          eq(deadlines.status, "active"),
        ),
      )
      .get();
    if (existing) {
      if (dueAt >= existing.dueAt) return { armed: false, dueAt: existing.dueAt };
      this.db.update(deadlines).set({ dueAt }).where(eq(deadlines.id, existing.id)).run();
      return { armed: true, dueAt };
    }
    this.db
      .insert(deadlines)
      .values({
        id: crypto.randomUUID(),
        kind,
        entityKey,
        repoName,
        detail: JSON.stringify(detail),
        dueAt,
        intervalMs: policy.intervalMs,
        firedCount: 0,
        maxFires: policy.maxFires,
        status: "active",
        createdAt: now,
      })
      .run();
    return { armed: true, dueAt };
  }

  /**
   * Fire every deadline that has come due: count the firing, re-arm for
   * the next rung of the ladder (or exhaust at maxFires), and insert the
   * wake. `firedCount` rides the wake so the Thinker can escalate (lane
   * lead first, supervisor once it repeats).
   */
  private fireDueDeadlines(now: number): void {
    const due = this.db
      .select()
      .from(deadlines)
      .where(and(eq(deadlines.status, "active"), lte(deadlines.dueAt, now)))
      .all();
    for (const d of due) {
      const firedCount = d.firedCount + 1;
      const exhausted = firedCount >= d.maxFires;
      this.db
        .update(deadlines)
        .set({
          firedCount,
          status: exhausted ? "exhausted" : "active",
          dueAt: exhausted ? d.dueAt : now + d.intervalMs,
        })
        .where(eq(deadlines.id, d.id))
        .run();
      const detail = { ...((d.detail ? JSON.parse(d.detail) : {}) as Record<string, unknown>), deadlineId: d.id, firedCount };
      this.record(`deadline.${d.kind}`, { repoName: d.repoName, detail, now });
      this.insertWake(
        { key: `dl:${d.id}:${firedCount}`, kind: d.kind, repoName: d.repoName, entityKey: d.entityKey, detail },
        now,
      );
    }
  }

  /**
   * Deliver due wakeups to the Thinker (`POST {thinker}/event`, LEDGER
   * bearer — same connection resolution as the cothink relay). Best-effort
   * with bounded backoff: a failure schedules a retry on the DO alarm;
   * after MAX_WAKE_ATTEMPTS the wake is abandoned, recorded on the live
   * bus and counted — a dropped wakeup is loud, never silent.
   */
  private async deliverPendingWakes(): Promise<void> {
    const now = Date.now();
    const due = this.db
      .select()
      .from(wakes)
      .where(and(eq(wakes.status, "pending"), lte(wakes.deliverBy, now)))
      .orderBy(asc(wakes.deliverBy))
      .limit(10)
      .all();
    if (due.length === 0) return;
    const conn = await settingsService(this.env).supervisorConnection();
    for (const row of due) {
      const delivered = await this.deliverWake(row, conn);
      if (delivered) {
        this.db.update(wakes).set({ status: "delivered" }).where(eq(wakes.key, row.key)).run();
        this.bump("wakes_delivered");
        continue;
      }
      const attempts = row.attempts + 1;
      if (attempts >= MAX_WAKE_ATTEMPTS) {
        this.db.update(wakes).set({ status: "abandoned", attempts }).where(eq(wakes.key, row.key)).run();
        this.bump("wakes_abandoned");
        this.ctx.storage.transactionSync(() => {
          this.record("wake.abandoned", {
            repoName: row.repoName,
            detail: { key: row.key, kind: row.kind, entityKey: row.entityKey, attempts },
            now,
          });
        });
        console.error(`[coordinator] wake ${row.key} (${row.kind}) abandoned after ${attempts} attempts`);
      } else {
        const retryIn = WAKE_RETRY_MS[Math.min(attempts - 1, WAKE_RETRY_MS.length - 1)] as number;
        this.db
          .update(wakes)
          .set({ attempts, deliverBy: now + retryIn })
          .where(eq(wakes.key, row.key))
          .run();
      }
    }
  }

  private async deliverWake(
    row: typeof wakes.$inferSelect,
    conn: { url?: string; token?: string },
  ): Promise<boolean> {
    // No Thinker connected on this deployment: retryable, not fatal — a
    // connection can be configured later and the outbox delivers itself.
    if (!conn.url || !conn.token) return false;
    try {
      const res = await fetch(`${conn.url}/event`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${conn.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          key: row.key,
          kind: row.kind,
          repoName: row.repoName,
          entityKey: row.entityKey,
          detail: row.detail ? (JSON.parse(row.detail) as unknown) : null,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /** Run a delivery pass, never letting it break the caller's write path. */
  private async deliverSafely(): Promise<void> {
    try {
      await this.deliverPendingWakes();
    } catch (e) {
      console.error("[coordinator] wake delivery pass failed", e);
    }
  }

  private bump(name: string, delta = 1): void {
    this.db
      .insert(counters)
      .values({ name, value: delta })
      .onConflictDoUpdate({
        target: counters.name,
        set: { value: sql`${counters.value} + ${delta}` },
      })
      .run();
  }

  private counter(name: string): number {
    const row = this.db
      .select({ value: counters.value })
      .from(counters)
      .where(eq(counters.name, name))
      .get();
    return row?.value ?? 0;
  }
}

function rowToLease(row: typeof leases.$inferSelect): Lease {
  return {
    id: row.id,
    changeId: row.changeId,
    agentId: row.agentId,
    repoName: row.repoName,
    scope: JSON.parse(row.scope) as Scope,
    grantedAt: row.grantedAt,
    expiresAt: row.expiresAt,
  };
}

function rowToContext(row: typeof contextRows.$inferSelect): ContextRow {
  return {
    key: row.key,
    value: row.value,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt,
  };
}
