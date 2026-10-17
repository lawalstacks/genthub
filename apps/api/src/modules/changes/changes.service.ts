import type { Intent, Scope } from "@genthub/contracts";
import { canonicalScope, partitionPathsByScope, scopesOverlap, wildcardPaths } from "@genthub/core";
import { AppError } from "../../lib/errors";
import { coordinatorFor } from "../coordinator/coordinator.client";
import { activityService } from "../activity/activity.service";
import { reposRepository } from "../repos/repos.repository";
import { runsRepository } from "../runs/runs.repository";
import type { DeclareChangeInput } from "./changes.types";
import { changesRepository } from "./changes.repository";
import { requireOwnership, createdByOf, type Actor } from "../../lib/actor";
import { reviewsService } from "../reviews/reviews.service";
import { scopeWithinLane } from "../../lib/scope-lane";

export type ReviewVerdict = "pass" | "fail" | "review";

/**
 * The subset of a Cloudflare Artifacts `cf.artifacts.repo.pushed` event the
 * review needs. Artifacts delivers the event as the Workflow payload, so the
 * fields arrive nested under `source` / `payload`; a flatter shape is also
 * accepted so the same code works if a transport hands us the inner object.
 */
export interface PushEventLike {
  type?: string;
  source?: { type?: string; namespace?: string; repoName?: string };
  payload?: { ref?: string; before?: string; after?: string; commits?: unknown[] };
  repoName?: string;
  ref?: string;
  before?: string;
  after?: string;
}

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
/**
 * The landability gate — one policy, shared by promote (which records the
 * merge) and authorize-merge (which is asked BEFORE the caller's git merge).
 * Both call sites evaluate identically, so a pre-merge authorization and the
 * promote that follows can never disagree: no agent lands anything its tier
 * and reviews do not allow, and the refusal happens before a commit moves the
 * target ref — never as post-hoc bookkeeping.
 */
async function assertLandable(
  env: Env,
  change: { id: string; status: string },
  actor?: Actor,
): Promise<void> {
  if (change.status === "conflicted") {
    throw AppError.conflict(
      "change failed review: paths outside the declared scope",
      "conflicted",
    );
  }
  if (change.status === "pushed") {
    throw AppError.conflict("change needs review before it can be promoted", "needs_review");
  }
  if (change.status !== "validated") {
    throw AppError.conflict("change has no validated push to promote", "not_validated");
  }
  // An agent credential must have sufficient trust to land changes (a
  // proposer cannot self-land by default). Admins bypass this.
  if (actor?.kind === "agent" && actor.agent.trustTier < 1) {
    throw AppError.forbidden(
      "this agent's trust tier may not promote changes",
      "insufficient_trust",
    );
  }
  // Tier ladder (Phase 3): tier-2+ platform runners self-land after the
  // deterministic tier-0 review; a tier-1 proposer additionally needs a
  // second-party approval recorded in review_requests — the conjunctive
  // gate. No approval ⇒ no merge, and self-review can never produce one.
  if (actor?.kind === "agent" && actor.agent.trustTier < 2) {
    const approved = await reviewsService(env).hasApproval(change.id);
    if (!approved) {
      throw AppError.conflict(
        "change needs a second-party approval before it can be promoted",
        "needs_approval",
      );
    }
  }
}

export function changesService(env: Env) {
  const repo = changesRepository(env);

  return {
    async declare(input: DeclareChangeInput, actor?: Actor) {
      const [task] = await repo.findTask(input.taskId);
      if (!task) throw AppError.notFound("task not found");

      const canonical = canonicalScope(input.scope);
      // Fail fast on glob-looking scope: `*` would be granted as a literal
      // filename and every real edit would then fail the plan check.
      const wild = wildcardPaths(canonical.paths);
      if (wild.length > 0) {
        throw AppError.badRequest(
          `scope paths may not contain wildcards (${wild.join(", ")}) — pass exact repo-relative prefixes, or ["/"] for the whole repo`,
          "invalid_scope_wildcard",
        );
      }
      const createdBy = actor ? (createdByOf(actor) ?? undefined) : undefined;

      // An agent may only declare changes under its own identity, and only within
      // the lane its credential is fenced to: bare path prefixes (any repo) or
      // repo-qualified ones (that repo only).
      if (actor?.kind === "agent") {
        if (input.agentId !== actor.agent.id) {
          throw AppError.forbidden(
            "an agent may only declare changes under its own identity",
            "identity_mismatch",
          );
        }
        const within = scopeWithinLane(
          canonical,
          actor.agent.allowedScopes,
          input.repoName,
        );
        if (!within.ok) {
          throw AppError.forbidden(
            `scope outside this agent's permitted lane: ${within.offending.join(", ")}`,
            "scope_not_permitted",
          );
        }
      }

      const id = crypto.randomUUID();
      const now = Date.now();

      // Fork-per-run: the change may only bind to a fork that dispatch
      // actually created for one of this task's runs — the agent cannot pick
      // an arbitrary repo to work in.
      if (input.forkRepo) {
        const [run] = await runsRepository(env).findByTaskAndFork(input.taskId, input.forkRepo);
        if (!run) {
          throw AppError.forbidden(
            `no run of this task works in fork "${input.forkRepo}"`,
            "invalid_fork",
          );
        }
      }

      await repo.insert({
        id,
        taskId: input.taskId,
        agentId: input.agentId,
        repoName: input.repoName,
        branch: input.branch ?? "main",
        intent: input.intent,
        scope: JSON.stringify(canonical),
        status: "declared",
        forkRepo: input.forkRepo ?? null,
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
        // The commit lives in the change's fork when fork-per-run; otherwise
        // (shared-repo flow) it lives in the canonical repo.
        changedPaths = await reposRepository(env).changedPaths(
          change.forkRepo ?? change.repoName,
          input.headCommit,
        );
      }

      const { inScope, outOfScope, verifiable } = partitionPathsByScope(
        changedPaths,
        scope,
      );
      let status =
        outOfScope.length > 0 ? "conflicted" : verifiable ? "validated" : "pushed";

      // A self-reported (declared) diff may never clear a conflict the
      // event-driven review found in the *same* real Artifacts commit. This
      // closes the race where the agent's self-report lands after the push
      // event: only a real diff (an `artifacts` push) or a later event review of
      // a *different* commit can lift a conflict.
      if (source === "declared" && status !== "conflicted") {
        const reviewRows = await repo.listReviews(id);
        const clearedBySelfReport = reviewRows.some((r) => {
          if (r.verdict !== "fail") return false;
          try {
            const signals = JSON.parse(r.signals) as { source?: string; after?: string };
            return (
              signals.source === "artifacts.repo.pushed" &&
              signals.after === input.headCommit
            );
          } catch {
            return false;
          }
        });
        if (clearedBySelfReport) status = "conflicted";
      }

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
      await assertLandable(env, change, actor);

      const mergeCommit = input.mergeCommit ?? change.headCommit ?? null;
      await repo.setMerged(id, mergeCommit, Date.now());
      await coordinatorFor(env, change.repoName).release(id);

      return { change: { id, status: "merged", ref, mergeCommit }, mergeCommit };
    },

    /**
     * Pre-merge authorization: the SAME gate as promote, evaluated before the
     * caller performs the git merge. The managed harness and any conforming
     * client ask here first; a refusal means the target ref is never touched,
     * so trust and review policy bind git itself — promote later records the
     * merge this allowed (and re-checks, defense in depth).
     */
    async authorizeMerge(id: string, actor?: Actor) {
      const [change] = await repo.findById(id);
      if (!change) throw AppError.notFound("not found");
      requireOwnership(actor, change.createdBy);
      if (change.status === "merged") {
        return { id, status: "merged" as const, allowed: true, ref: change.branch };
      }
      await assertLandable(env, change, actor);
      return { id, status: change.status, allowed: true, ref: change.branch };
    },

    /**
     * Review a commit that landed via a real `git push`, driven by the Artifacts
     * `cf.artifacts.repo.pushed` event (see `ReviewWorkflow`). This is the
     * second defense layer: the change's scope is checked against the *actual*
     * commit in Artifacts, not a self-report, so a push that never called the
     * API is still reviewed.
     *
     * Matching is race-free: the managed harness pushes a scratch branch named
     * `agent/<changeId[0:8]>`, so the branch alone identifies the change even
     * before the agent reports a head commit. A push matching no change is
     * recorded as `push.observed` (an uncoordinated commit) and left untouched.
     *
     * The review only *records*: it writes a tier-0 review row, sets the change
     * status (validated | conflicted | pushed), and emits `review.recorded` on
     * the repo bus. It never merges or releases the lease — promotion stays the
     * agent's (or operator's) explicit next step.
     */
    async reviewLandedPush(event: PushEventLike) {
      const repoName = event.source?.repoName ?? event.repoName ?? null;
      const ref = event.payload?.ref ?? event.ref ?? null;
      const before = event.payload?.before ?? event.before ?? null;
      const after = event.payload?.after ?? event.after ?? null;

      if (!repoName || !after) {
        return {
          matched: false as const,
          reason: repoName ? "no_commit" : "no_repo",
          repoName,
          ref,
          after,
          matchedBy: null,
        };
      }

      const branch = ref?.startsWith("refs/heads/")
        ? ref.slice("refs/heads/".length)
        : ref ?? "";

      // Exactly one read of the landed commit, shared by the merge-parent
      // matching below and the diff review afterwards: Artifacts reads are the
      // hot path here (one per push event).
      const repos = reposRepository(env);
      const landed = await repos.readCommit(repoName, after);

      // Prefer the scratch-branch convention (`agent/<changeId[0:8]>`); fall
      // back to a reported head commit for harnesses that name branches freely.
      // The queries match on BOTH sides of the fork boundary, so an event on a
      // run's fork finds the same change an event on the canonical repo does.
      const byBranch = branch.startsWith("agent/")
        ? (await repo.findByIdPrefix(repoName, branch.slice("agent/".length)))[0]
        : undefined;
      let change = byBranch ?? (await repo.findByHead(repoName, after))[0];
      let matchedBy: "branch" | "head" | "merged" | "parent" | null = byBranch
        ? "branch"
        : change
          ? "head"
          : null;

      // A promotion's merge push: match the change whose recorded merge is
      // this commit, or — racing the promote call — whose reported head is one
      // of the merge commit's parents (the scratch head). Without this, every
      // managed promote on the canonical ref would read as `push.observed`.
      if (!change) {
        const byMerge = (await repo.findByMerge(repoName, after))[0];
        if (byMerge) {
          change = byMerge;
          matchedBy = "merged";
        } else {
          const parents = landed?.parents ?? [];
          if (parents.length) {
            const byParent = (await repo.findByHeads(repoName, parents))[0];
            // Only a not-yet-merged change can claim a commit that sits on top
            // of its recorded work: that is the promote race (the merge push
            // landed, the promote call hasn't recorded it yet). Once merged,
            // any later commit stacking on the merge is new work — attributing
            // it here would retroactively re-review and flip a closed change.
            if (byParent && byParent.status !== "merged") {
              change = byParent;
              matchedBy = "parent";
            }
          }
        }
      }

      if (!change) {
        await coordinatorFor(env, repoName).recordReview({
          type: "push.observed",
          repoName,
          detail: { ref, before, after, uncoordinated: true },
        });
        return { matched: false as const, reason: "no_change", repoName, ref, after, matchedBy };
      }

      const scope = canonicalScope(JSON.parse(change.scope) as Scope);

      // Read the *real* diff for the landed commit. An unreadable commit is
      // unverifiable rather than an empty (silently passing) diff.
      const commitKnown = landed !== null;
      const changedPaths = commitKnown
        ? await repos.changedPaths(repoName, after)
        : [];

      const { inScope, outOfScope, verifiable } = partitionPathsByScope(changedPaths, scope);
      const review = tier0Review({
        changedPaths,
        inScope,
        outOfScope,
        verifiable: verifiable && commitKnown,
      });

      const status = !commitKnown
        ? "pushed"
        : outOfScope.length > 0
          ? "conflicted"
          : verifiable
            ? "validated"
            : "pushed";

      await repo.insertReview({
        id: crypto.randomUUID(),
        changeId: change.id,
        tier: 0,
        verdict: review.verdict,
        signals: JSON.stringify({
          ...review.signals,
          source: "artifacts.repo.pushed",
          ref,
          before,
          after,
          matchedBy,
        }),
        createdAt: Date.now(),
      });

      // Never downgrade a change that already merged (a promotion's merge push).
      if (change.status !== "merged") {
        await repo.setHead(change.id, after, status);
      }

      // Announce on the canonical repo's bus even when the event fired on a
      // fork — that's the bus the console (and other agents) watch.
      const busRepo = change.repoName;
      await coordinatorFor(env, busRepo).recordReview({
        changeId: change.id,
        repoName: busRepo,
        agentId: change.agentId ?? undefined,
        detail: { verdict: review.verdict, status, after, ref, matchedBy, outOfScope },
      });

      return {
        matched: true as const,
        changeId: change.id,
        repoName,
        forkRepo: change.forkRepo,
        ref,
        after,
        matchedBy,
        verdict: review.verdict,
        status,
        inScope,
        outOfScope,
        changedPaths,
      };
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
