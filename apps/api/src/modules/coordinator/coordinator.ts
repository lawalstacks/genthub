import { DurableObject } from "cloudflare:workers";
import type { Intent, Lease, Scope } from "@genthub/contracts";
import { canonicalScope, leaseDecision } from "@genthub/core";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { and, asc, count, desc, eq, gt, lte, min, sql } from "drizzle-orm";
import { coordinatorEvents, contextRows, coordinatorSchema, counters, leases } from "./coordinator.schema";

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
      return {
        active: activeRow?.n ?? 0,
        granted: this.counter("granted"),
        denied: this.counter("denied"),
        expired: this.counter("expired"),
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

  async alarm(): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
    });
    this.flush();
    await this.syncAlarm();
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

  private async syncAlarm(): Promise<void> {
    const row = this.db
      .select({ next: min(leases.expiresAt) })
      .from(leases)
      .where(eq(leases.status, "active"))
      .get();
    const next = row?.next ?? null;
    if (next === null) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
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

    // Queue for the SSE stream; flushed once the enclosing transaction commits.
    this.pending.push({
      seq: inserted?.seq ?? 0,
      type,
      changeId: p.changeId ?? null,
      agentId: p.agentId ?? null,
      repoName: p.repoName ?? null,
      detail: p.detail ?? null,
      createdAt: p.now,
    });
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
