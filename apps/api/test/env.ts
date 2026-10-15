import { env as runtimeEnv } from "cloudflare:workers";
import { FakeArtifacts } from "./helpers/fake-artifacts";

/**
 * Build the Env handed to the Hono app in tests.
 *
 * - DB: the REAL D1 binding from the pool — Miniflare backs it with local
 *   SQLite and applies apps/api/migrations on startup, so Drizzle runs
 *   against actual SQL semantics, not a mock.
 * - ARTIFACTS: fake (no local Artifacts emulation; remote service anyway).
 * - ADMIN_TOKEN / ENVIRONMENT: from wrangler.test.jsonc vars.
 */
export function testEnv(): Env {
  // workers-types types env as Cloudflare.Env (DB/ARTIFACTS/ENVIRONMENT only);
  // ADMIN_TOKEN is our manual augmentation, so go through the global Env shape.
  const runtime = runtimeEnv as unknown as Env;
  return {
    DB: runtime.DB,
    ARTIFACTS: new FakeArtifacts() as unknown as Artifacts,
    COORDINATOR: runtime.COORDINATOR,
    ADMIN_TOKEN: runtime.ADMIN_TOKEN,
    LEDGER_TOKEN: (runtime as unknown as { LEDGER_TOKEN?: string }).LEDGER_TOKEN,
    ENVIRONMENT: runtime.ENVIRONMENT,
    SESSION_SECRET:
      (runtime as unknown as { SESSION_SECRET?: string }).SESSION_SECRET ?? "test-session-secret",
    EMAIL_FROM: (runtime as unknown as { EMAIL_FROM?: string }).EMAIL_FROM,
    // Managed-run bindings are not exercised unless a test dispatches a task.
    // Provide inert stubs so the Env shape is complete.
    RUN_QUEUE: {
      send: async () => {},
    } as unknown as Queue<{ runId: string }>,
    RUN_WORKFLOW: {
      create: async () => ({ id: "test-workflow" }),
    } as unknown as Workflow<{ runId: string }>,
    REVIEW_WORKFLOW: {
      create: async () => ({ id: "test-review-workflow" }),
    } as unknown as Workflow<{ source?: { repoName?: string } }>,
    RUNNER_URL: "https://runner.test",
    RUNNER_SECRET: "test-runner-secret",
  };
}

/** Test helper: query D1 directly with real SQL to assert persisted state. */
export async function queryD1<T>(sql: string, ...params: unknown[]): Promise<T[]> {
  const stmt = runtimeEnv.DB.prepare(sql);
  const { results } = await (params.length ? stmt.bind(...params) : stmt).all();
  return results as T[];
}

export function adminHeaders(extra: Record<string, string> = {}): Record<string, string> {
  // Read the token from the runtime env rather than hardcoding it: Miniflare
  // loads `apps/api/.dev.vars` for local dev, which overrides the
  // wrangler.test.jsonc var. Using the live env keeps tests correct either way.
  const token = (runtimeEnv as unknown as { ADMIN_TOKEN?: string }).ADMIN_TOKEN ?? "test-admin-token";
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    ...extra,
  };
}