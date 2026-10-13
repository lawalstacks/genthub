/**
 * Manual augmentation for bindings Wrangler cannot generate types for.
 *
 * `wrangler types` generates the real `Env` interface (DB, ARTIFACTS,
 * ENVIRONMENT) in `worker-configuration.d.ts`. Secrets set via
 * `wrangler secret put` are runtime-only, so we merge them in here.
 */
declare global {
  interface Env {
    ADMIN_TOKEN: string;
  }
}

export {};