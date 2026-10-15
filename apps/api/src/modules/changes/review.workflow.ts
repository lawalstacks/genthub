import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { changesService, type PushEventLike } from "./changes.service";

export type ReviewParams = PushEventLike;

/**
 * ReviewWorkflow — the durable, event-driven review of a landed commit.
 *
 * Cloudflare starts one instance of this workflow for every Artifacts
 * `cf.artifacts.repo.pushed` event (see `triggers.events` in wrangler.jsonc).
 * The workflow is a thin, durable adapter: it hands the event to the same
 * tier-0 review the push endpoint runs, so a commit that lands over plain git —
 * even one whose agent never called our API — is still reviewed against the
 * change's declared scope.
 *
 * It is *not* a new agent and *not* new review logic. Tier-0 review is
 * deterministic platform code (an agent must not grade its own work); this just
 * makes it fire from the git host's event instead of a self-report.
 */
export class ReviewWorkflow extends WorkflowEntrypoint<Env, ReviewParams> {
  async run(event: Readonly<WorkflowEvent<ReviewParams>>, step: WorkflowStep) {
    return step.do("review-landed-push", async () => {
      return changesService(this.env).reviewLandedPush(event.payload);
    });
  }
}
