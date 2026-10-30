import { AppError } from "../../lib/errors";
import { createdByOf, type Actor } from "../../lib/actor";
import { coordinatorFor } from "../coordinator/coordinator.client";
import { agentsRepository } from "../agents/agents.repository";
import { changesRepository } from "../changes/changes.repository";
import { reviewsRepository } from "./reviews.repository";

/**
 * Second-party review (Phase 3) — the conjunctive half of the promote gate.
 *
 * Tier ladder, as enforced in `changes.service.promote`:
 * - tier 0: may not promote at all (unchanged),
 * - tier 1: may promote ONLY a change that passed tier-0 review AND carries an
 *   `approved` review from a DIFFERENT identity (this module's rows),
 * - tier 2+: platform runners — self-promote after tier-0 alone,
 * - admin: bypasses everything.
 *
 * Self-review is impossible by construction: `respond` rejects any responder
 * whose identity equals the change's author, so an approval row in here is
 * always someone else's judgement. Reviewers are ordinary agent (or human)
 * identities — assign one with `requestedFrom`, or leave the request open.
 */
export function reviewsService(env: Env) {
  const repo = reviewsRepository(env);

  /** The actor's stable identity string (agents/users); admin and the
   *  platform supervisor get labels. The supervisor is the platform-wide
   *  authority (see Actor) — without this it 401'd on every review call,
   *  which silently stranded validated changes. */
  const identityOf = (actor: Actor | undefined): string => {
    const id = createdByOf(actor);
    if (id) return id;
    if (actor?.kind === "admin") return "admin";
    if (actor?.kind === "supervisor") return "supervisor";
    throw new AppError(401, "unauthorized", "unauthorized");
  };

  return {
    /**
     * Ask for a second-party review of a change. Anyone authenticated may
     * request (normally the change's author, before promote). `requestedFrom`
     * assigns a specific reviewer identity; omitted = open to any eligible
     * reviewer. Duplicate pending requests to the SAME reviewer are returned
     * as-is (idempotent claim); requests to different reviewers stack.
     */
    async request(
      changeId: string,
      requestedFrom: string | undefined,
      actor: Actor | undefined,
    ) {
      const [change] = await changesRepository(env).findById(changeId);
      if (!change) throw AppError.notFound("change not found");

      const requestedBy = identityOf(actor);

      if (requestedFrom) {
        const [reviewer] = await agentsRepository(env).findById(requestedFrom);
        if (!reviewer) throw AppError.notFound("reviewer agent not found");
        const existing = await repo.listForChange(changeId);
        const dup = existing.find(
          (r) => r.status === "pending" && r.requestedFrom === requestedFrom,
        );
        if (dup) return { review: dup };
      }

      const id = crypto.randomUUID();
      const now = Date.now();
      await repo.insert({
        id,
        changeId,
        repoName: change.repoName,
        requestedBy,
        requestedFrom: requestedFrom ?? null,
        status: "pending",
        createdAt: now,
      });
      const [row] = await repo.findById(id);
      await coordinatorFor(env, change.repoName).recordReview({
        type: "review.requested",
        changeId,
        repoName: change.repoName,
        detail: { requestedBy, requestedFrom: requestedFrom ?? null },
      });
      return { review: row! };
    },

    /**
     * Approve or reject a pending review request. Server-enforced rules:
     * - the change's author may never respond (self_review → 403),
     * - a directed request may only be answered by its addressee (or admin),
     * - a responded request is immutable (already_responded → 409).
     * A rejection does not flip change state by itself — it simply never
     * produces the approval the promote gate requires, and lands in the ledger.
     */
    async respond(
      requestId: string,
      verdict: "approved" | "rejected",
      reason: string | undefined,
      actor: Actor | undefined,
    ) {
      const [request] = await repo.findById(requestId);
      if (!request) throw AppError.notFound("review request not found");
      if (request.status !== "pending") {
        throw AppError.conflict("review request already responded", "already_responded");
      }

      const [change] = await changesRepository(env).findById(request.changeId);
      if (!change) throw AppError.notFound("change not found");

      const responder = identityOf(actor);
      if (change.createdBy && change.createdBy === responder) {
        throw AppError.forbidden(
          "a change's author may not review their own change",
          "self_review",
        );
      }
      if (
        request.requestedFrom &&
        request.requestedFrom !== responder &&
        actor?.kind !== "admin" &&
        actor?.kind !== "supervisor"
      ) {
        throw AppError.forbidden(
          `this review was requested from ${request.requestedFrom}`,
          "wrong_reviewer",
        );
      }

      const now = Date.now();
      await repo.setStatus(requestId, {
        status: verdict,
        respondedBy: responder,
        reason: reason ?? null,
        respondedAt: now,
      });
      const [row] = await repo.findById(requestId);

      await coordinatorFor(env, request.repoName).recordReview({
        type: "review.responded",
        changeId: request.changeId,
        repoName: request.repoName,
        agentId: responder,
        detail: { verdict, respondedBy: responder, reason: reason ?? null },
      });
      return { review: row! };
    },

    /** A change's review requests, newest first (public read). */
    async list(changeId: string) {
      return { reviews: await repo.listForChange(changeId) };
    },

    /** Promote gate: does this change carry an approved second-party review? */
    async hasApproval(changeId: string): Promise<boolean> {
      return (await repo.approvedFor(changeId)).length > 0;
    },
  };
}
