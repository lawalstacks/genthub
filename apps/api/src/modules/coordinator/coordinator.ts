import { DurableObject } from "cloudflare:workers";
import type { Intent, Lease, Scope } from "@genthub/contracts";
import { canonicalScope, leaseDecision } from "@genthub/core";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { and, count, desc, eq, lte, min, sql } from "drizzle-orm";
import { coordinatorEvents, coordinatorSchema, counters, leases } from "./coordinator.schema";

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

/** Floor/ceiling for lease TTL so a client can neither hog nor thrash a region. */
const MIN_TTL_MS = 5_000;
const MAX_TTL_MS = 60 * 60 * 1000;

function clampTtl(ttlMs: number | undefined): number {
  if (!Number.isFinite(ttlMs)) return 60_000;
  return Math.min(Math.max(ttlMs as number, MIN_TTL_MS), MAX_TTL_MS);
}

export class RepoCoordinator extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase<typeof coordinatorSchema>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema: coordinatorSchema });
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
    if (outcome.allowed) await this.syncAlarm();
    return outcome;
  }

  /** Explicitly release a lease (agent finished / abandoned). */
  async release(changeId: string): Promise<boolean> {
    const now = Date.now();
    const released = this.ctx.storage.transactionSync(() =>
      this.releaseChange(changeId, now, "released"),
    );
    await this.syncAlarm();
    return released;
  }

  /** Active leases for this repo, expired ones already pruned. */
  async listActive(): Promise<Lease[]> {
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
      return this.activeLeases();
    });
  }

  /** The current active lease held by a change, if any. */
  async leaseFor(changeId: string): Promise<Lease | null> {
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
      const row = this.db
        .select()
        .from(leases)
        .where(and(eq(leases.changeId, changeId), eq(leases.status, "active")))
        .get();
      return row ? rowToLease(row) : null;
    });
  }

  /** Counters for the dashboard ("conflicts prevented" headline). */
  async stats(): Promise<CoordinatorStats> {
    const now = Date.now();
    return this.ctx.storage.transactionSync(() => {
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

  // -------------------------------------------------------------------------
  // Alarm — reclaim leases from dead agents.
  // -------------------------------------------------------------------------

  async alarm(): Promise<void> {
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.expireLeases(now);
    });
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
    this.db
      .insert(coordinatorEvents)
      .values({
        type,
        changeId: p.changeId ?? null,
        agentId: p.agentId ?? null,
        repoName: p.repoName ?? null,
        detail: p.detail === undefined ? null : JSON.stringify(p.detail),
        createdAt: p.now,
      })
      .run();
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
