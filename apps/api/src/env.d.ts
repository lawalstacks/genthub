/**
 * Manual augmentation for bindings Wrangler cannot generate types for.
 *
 * `wrangler types` generates the real `Env` interface (DB, ARTIFACTS,
 * ENVIRONMENT) in `worker-configuration.d.ts`. Secrets set via
 * `wrangler secret put` are runtime-only, so we merge them in here.
 *
 * SEND_EMAIL is the Cloudflare Email Sending API binding. It is declared as a
 * structural sender so the code typechecks BEFORE the binding is added to
 * wrangler.jsonc (a verified sender domain is still needed to activate it).
 */
interface EmailSenderLike {
  send(message: {
    from: string | { name?: string; email: string };
    subject: string;
    to?: string | { name?: string; email: string } | (string | { name?: string; email: string })[];
    text?: string;
    html?: string;
  }): Promise<unknown>;
}

declare global {
  interface Env {
    ADMIN_TOKEN: string;
    /**
     * The platform supervisor's credential (the Thinker). Bearer-matching it
     * resolves the `supervisor` actor — same powers as admin, used for the
     * notify write path and Thinker-side ledger reads. Shared secret with
     * the genthub-thinker worker.
     */
    LEDGER_TOKEN?: string;
    /** Signing key for session cookies. Required for auth providers. */
    SESSION_SECRET?: string;
    /** Verified sender for the Email Sending API, e.g. "no-reply@example.com". */
    EMAIL_FROM?: string;
    GITHUB_CLIENT_ID?: string;
    GITHUB_CLIENT_SECRET?: string;
    /** Overrides the default prod callback URL for the GitHub OAuth app. */
    GITHUB_REDIRECT_URI?: string;
    SEND_EMAIL?: EmailSenderLike;
    LEDGER_TOKEN?: string;
    /** Base URL of the Thinker worker (cothink relay); prod default when unset. */
    THINKER_URL?: string;
    /** Queue of admitted managed runs (produced on dispatch). */
    RUN_QUEUE: Queue<{ runId: string }>;
    /** Durable Workflow that executes one managed run. */
    RUN_WORKFLOW: Workflow<{ runId: string }>;
    /**
     * Durable Workflow that reviews one landed Artifacts push. Triggered by
     * `cf.artifacts.repo.pushed`; the payload is the Artifacts event object.
     */
    REVIEW_WORKFLOW: Workflow<{
      source?: { repoName?: string };
      payload?: { ref?: string; before?: string; after?: string };
    }>;
    /** Base URL of the managed runner Worker (the sandbox host). */
    RUNNER_URL: string;
    /** Shared secret presented to the runner on container-triggering calls. */
    RUNNER_SECRET?: string;
  }
}

export {};