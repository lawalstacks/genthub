import type { Intent, Scope } from "@genthub/contracts";
import { canonicalScope, partitionPathsByScope, scopesOverlap } from "@genthub/core";
import { AppError } from "../../lib/errors";
import { coordinatorFor } from "../coordinator/coordinator.client";
import { activityService } from "../activity/activity.service";
import { reposRepository } from "../repos/repos.repository";
import type { DeclareChangeInput } from "./changes.types";
import { changesRepository } from "./changes.repository";
import { requireOwnership, type Actor } from "../../lib/actor";

export type ReviewVerdict = "pass" | "fail" | "review";

/** Structured output of the deterministic tier-0 review (stored as JSON). */
export interface Tier0Signals {
  tier: 0;
  kind: "scope-verification";
  verdict: ReviewVerdict;
  changedFiles: number;
  inScope: number;
  outOfScope: string[];
  verifiable: boolean;
}

/**
 * Tier-0 review — deterministic, and it runs on *every* push. It is the durable
 * record of the push-time verification: did the change touch only what it
 * reserved? A failing verdict (out-of-scope paths) blocks promotion; an
 * unverifiable (symbol-only) scope is held for review rather than silently
 * passed. Higher tiers (agent reviewers, human spot-checks) arrive in Phase 5.
 */
export function tier0Review(input: {
  changedPaths: string[];
  inScope: string[];
  outOfScope: string[];
  verifiable: boolean;
}): { verdict: ReviewVerdict; signals: Tier0Signals } {
  const verdict: ReviewVerdict =
    input.outOfScope.length > 0 ? "fail" : input.verifiable ? "pass" : "review";
  return {
    verdict,
    signals: {
      tier: 0,
      kind: "scope-verification",
      verdict,
      changedFiles: input.changedPaths.length,
      inScope: input.inScope.length,
      outOfScope: input.outOfScope,
      verifiable: input.verifiable,
    },
  };
}

/**
 * Changes service — the coupling of the D1 registry with the per-repo
 * coordinator. Declaring a change registers it, then asks the coordinator for
 * an atomic scoped lease. Denied leases stay `declared` and surface the holders.
 */
export function changesService(env: Env) {
  const repo = changesRepository(env);

  return {
    async declare(input: DeclareChangeInput, createdBy?: string) {
      const [task] = await repo.findTask(input.taskId);
      if (!task) throw AppError.notFound("task not found");

      const canonical = canonicalScope(input.scope);
      const id = crypto.randomUUID();
      const now = Date.now();

      await repo.insert({
        id,
        taskId: input.taskId,
        agentId: input.agentId,
        repoName: input.repoName,
        branch: input.branch ?? "main",
        intent: input.intent,
        scope: JSON.stringify(canonical),
        status: "declared",
        createdBy: createdBy ?? null,
        createdAt: now,
      });

      const intent: Intent = {
        changeId: id,
        agentId: input.agentId,
        taskId: input.taskId,
        scope: canonical,
        text: input.intent,
        ttlMs: input.ttlMs ?? 60_000,
      };
      const outcome = await coordinatorFor(env, input.repoName).grantIntent(
        intent,
        input.repoName,
      );

      if (!outcome.allowed) {
        return {
          leased: false as const,
          change: { id, status: "declared", scope: canonical },
          holders: outcome.holders,
          reason: outcome.reason,
          retryAfter: outcome.retryAfter,
        };
      }

      await repo.setStatus(id, "leased");
      return {
        leased: true as const,
        change: { id, status: "leased", scope: canonical },
        lease: outcome.lease!,
      };
    },

    async list(filters: { repo?: string; status?: string; limit?: number }) {
      const rows = await repo.list(filters);
      return {
        changes: rows.map((row) => ({ ...row, scope: JSON.parse(row.scope) as Scope })),
      };
    },

    async detail(id: string) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      const reviewRows = await repo.listReviews(id);
      return {
        change: { ...change, scope: JSON.parse(change.scope) as Scope },
        reviews: reviewRows.map((r) => ({
          ...r,
          signals: JSON.parse(r.signals) as Tier0Signals,
        })),
      };
    },

    /**
     * Record a pushed head commit and validate the actual diff against the
     * lease. This is G3 — predict, then verify: the agent declared a scope up
     * front, and here we check what it really touched.
     *
     * `changedPaths` may be supplied by the harness (which knows the diff from
     * git); otherwise we compute it from Artifacts by walking the commit
     * against its first parent. Out-of-scope paths mark the change
     * `conflicted`; an unverifiable (symbol-only) scope is recorded as
     * `pushed` rather than silently validated.
     */
    async push(
      id: string,
      input: { headCommit: string; changedPaths?: string[] },
      actor?: Actor,
    ) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);

      const scope = canonicalScope(JSON.parse(change.scope) as Scope);

      let source: "declared" | "artifacts" = "declared";
      let changedPaths = input.changedPaths;
      if (!changedPaths) {
        source = "artifacts";
        changedPaths = await reposRepository(env).changedPaths(
          change.repoName,
          input.headCommit,
        );
      }

      const { inScope, outOfScope, verifiable } = partitionPathsByScope(
        changedPaths,
        scope,
      );
      const status =
        outOfScope.length > 0 ? "conflicted" : verifiable ? "validated" : "pushed";

      await repo.setHead(id, input.headCommit, status);

      // Every push produces a review record — tier-0 deterministic verification.
      const review = tier0Review({ changedPaths, inScope, outOfScope, verifiable });
      const reviewId = crypto.randomUUID();
      const reviewedAt = Date.now();
      await repo.insertReview({
        id: reviewId,
        changeId: id,
        tier: 0,
        verdict: review.verdict,
        signals: JSON.stringify(review.signals),
        createdAt: reviewedAt,
      });

      return {
        change: {
          id,
          status,
          headCommit: input.headCommit,
          scope,
        },
        validation: {
          verified: verifiable,
          source,
          changedPaths,
          inScope,
          outOfScope,
        },
        review: {
          id: reviewId,
          changeId: id,
          tier: 0,
          verdict: review.verdict,
          signals: review.signals,
          createdAt: reviewedAt,
        },
      };
    },

    /**
     * Promote a validated change — the reintegration gate. Promotion is allowed
     * only when the tier-0 review passed (status `validated`): a conflicted
     * change fails closed, and an unverifiable one is held for review. The
     * runner performs the actual git merge with its lease-scoped token and
     * reports the resulting commit, which is recorded here.
     */
    async promote(
      id: string,
      input: { mergeCommit?: string; ref?: string },
      actor?: Actor,
    ) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);

      const ref = input.ref ?? change.branch;

      if (change.status === "merged") {
        return {
          change: { id, status: "merged", ref, mergeCommit: change.mergedCommit },
          mergeCommit: change.mergedCommit,
        };
      }
      if (change.status === "conflicted") {
        throw AppError.conflict(
          "change failed review: paths outside the declared scope",
          "conflicted",
        );
      }
      if (change.status === "pushed") {
        throw AppError.conflict(
          "change needs review before it can be promoted",
          "needs_review",
        );
      }
      if (change.status !== "validated") {
        throw AppError.conflict("change has no validated push to promote", "not_validated");
      }

      const mergeCommit = input.mergeCommit ?? change.headCommit ?? null;
      await repo.setMerged(id, mergeCommit, Date.now());
      await coordinatorFor(env, change.repoName).release(id);

      return { change: { id, status: "merged", ref, mergeCommit }, mergeCommit };
    },

    /**
     * Mint the Artifacts **write** token for a leased change.
     *
     * This is where coordination becomes authority: a write key is issued
     * *only* while the change holds a live lease, and its TTL is clamped so the
     * token can never outlive the lease. No lease → no key.
     */
    async mintLeaseToken(id: string, actor?: Actor) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);

      if (change.status !== "leased") {
        throw AppError.conflict(
          "change has no active lease to mint a token for",
          "not_leased",
        );
      }

      const lease = await coordinatorFor(env, change.repoName).leaseFor(id);
      if (!lease) {
        throw AppError.conflict("lease expired or not held", "not_leased");
      }

      const ttlSeconds = Math.max(
        60,
        Math.min(86_400, Math.ceil((lease.expiresAt - Date.now()) / 1000)),
      );
      const minted = await reposRepository(env).mintToken(
        change.repoName,
        "write",
        ttlSeconds,
      );

      return {
        changeId: id,
        repo: change.repoName,
        scope: "write" as const,
        ttlSeconds,
        token: minted.token,
        expiresAt: minted.expiresAt,
        leaseExpiresAt: lease.expiresAt,
      };
    },

    async release(id: string, actor?: Actor) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);
      const released = await coordinatorFor(env, change.repoName).release(id);
      if (released) await repo.setStatus(id, "abandoned");
      return { changeId: id, released };
    },

    /**
     * Record a work-activity step for a change. The change's owner (the agent
     * that declared it, or an admin) is the only writer. Coarse milestones also
     * ping the repo's live bus; fine-grained detail is always stored in D1.
     */
    async recordActivity(
      id: string,
      input: {
        type: string;
        message?: string;
        kind?: string;
        detail?: unknown;
        milestone?: boolean;
      },
      actor?: Actor,
    ) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);

      // Prefer the acting agent's identity; fall back to the change's declared agent.
      const agentId = actor?.kind === "agent" ? actor.agent.id : change.agentId;
      return activityService(env).record({
        repoName: change.repoName,
        changeId: id,
        agentId,
        kind: input.kind ?? "change",
        type: input.type,
        message: input.message ?? null,
        detail: input.detail,
        milestone: input.milestone,
      });
    },

    checkOverlap(a: Scope, b: Scope): boolean {
      return scopesOverlap(a, b);
    },
  };
}
