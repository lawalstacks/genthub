import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/**
 * Runs ALL tests inside a real workerd runtime via Miniflare
 * (@cloudflare/vitest-plugin).
 *
 * - API tests: bindings come from apps/api/wrangler.test.jsonc — the D1
 *   binding is backed by real local SQLite (and migrations/ are applied), so
 *   Drizzle executes against actual SQL semantics. Artifacts has no local
 *   emulation, so tests inject a fake via the app's Env object instead.
 * - packages/core tests are pure logic and run fine inside workerd too.
 */
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: {
        configPath: "./apps/api/wrangler.test.jsonc",
      },
    }),
  ],
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    setupFiles: ["./apps/api/test/setup.ts"],
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});