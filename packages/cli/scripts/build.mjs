import { build } from "esbuild";
import { chmod } from "node:fs/promises";

/**
 * Bundle the CLI into a single, dependency-free ESM file for npm.
 *
 * Everything the CLI imports at runtime is stdlib/global (`fetch`,
 * `URLSearchParams`, `process`); `@genthub/contracts` is imported with
 * `import type` only, so esbuild drops it and the published package needs no
 * runtime dependencies. That is what makes `npx @genthub/cli …` instant.
 */
await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  banner: { js: "#!/usr/bin/env node" },
  external: ["@genthub/contracts"],
  legalComments: "none",
  logLevel: "info",
});

// npm sets the executable bit for `bin` entries on install, but make it local-
// friendly too so `./dist/index.js` can be run straight after a build.
await chmod("dist/index.js", 0o755);
