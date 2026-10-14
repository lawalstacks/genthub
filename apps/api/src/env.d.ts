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
    /** Signing key for session cookies. Required for auth providers. */
    SESSION_SECRET?: string;
    /** Verified sender for the Email Sending API, e.g. "no-reply@example.com". */
    EMAIL_FROM?: string;
    GITHUB_CLIENT_ID?: string;
    GITHUB_CLIENT_SECRET?: string;
    /** Overrides the default prod callback URL for the GitHub OAuth app. */
    GITHUB_REDIRECT_URI?: string;
    SEND_EMAIL?: EmailSenderLike;
  }
}

export {};