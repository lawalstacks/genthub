import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Dev: proxy /v1 to the local Wrangler worker so cookies, SSE and the
// WebSocket upgrade behave as they do in production (same origin). Prod: the API
// Worker serves dist/ via Static Assets, so there is no build-time API base URL
// to configure.
//
// Override the dev API port with GENTHUB_API_URL (e.g. if 8787 is taken):
//   GENTHUB_API_URL=http://localhost:8790 pnpm dev
// Read via globalThis so the config type-checks without pulling in Node types.
const env =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const apiTarget = env.GENTHUB_API_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist", emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      "/v1": {
        target: apiTarget,
        changeOrigin: true,
        // Forward the WebSocket upgrade for the live event feed.
        ws: true,
      },
    },
  },
});
