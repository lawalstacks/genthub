import { defineConfig } from "drizzle-kit";

// Single source of truth for metadata storage: apps/api/src/db/schema.ts
// Generate SQL + snapshot:  pnpm db:generate   (drizzle-kit generate)
// Apply locally:            pnpm db:apply:local
// Apply to prod:            wrangler d1 migrations apply genthub-db --remote
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./migrations",
});