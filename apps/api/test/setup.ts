/**
 * Test setup — applies the REAL D1 migrations to the emulated database before
 * tests run, exactly like `wrangler d1 migrations apply --local`:
 *
 *   1. reads apps/api/migrations/meta/_journal.json (order + tags),
 *   2. runs each pending migration's SQL, split on `--> statement-breakpoint`,
 *   3. records applied migrations in the standard `__drizzle_migrations` table
 *      (id, hash, created_at) so it is idempotent across files/re-runs.
 *
 * The pool gives each test file its own isolated storage, so this runs once per
 * file via beforeAll. If we ever add a migration and forget to import its SQL
 * here, the setup fails loudly instead of testing against a half-migrated DB.
 */
import { beforeAll } from "vitest";
import { env } from "cloudflare:workers";
import journal from "../migrations/meta/_journal.json";
import sql0000 from "../migrations/0000_odd_chameleon.sql?raw";
import sql0001 from "../migrations/0001_sleepy_zodiak.sql?raw";
import sql0002 from "../migrations/0002_melodic_lake.sql?raw";
import sql0003 from "../migrations/0003_stale_star_brand.sql?raw";
import sql0004 from "../migrations/0004_dapper_ozymandias.sql?raw";
import sql0005 from "../migrations/0005_redundant_giant_girl.sql?raw";
import sql0006 from "../migrations/0006_furry_tinkerer.sql?raw";
import sql0007 from "../migrations/0007_mushy_sunspot.sql?raw";
import sql0008 from "../migrations/0008_yellow_sister_grimm.sql?raw";
import sql0009 from "../migrations/0009_oval_ender_wiggin.sql?raw";
import sql0010 from "../migrations/0010_overrated_the_stranger.sql?raw";

// IMPORTANT: every journal entry must have its SQL imported above and be listed
// here, keyed by the journal tag. Kept explicit (not a disk glob) so a new
// migration is a conscious, reviewable change.
const SQL_BY_TAG: Record<string, string> = {
  "0000_odd_chameleon": sql0000,
  "0001_sleepy_zodiak": sql0001,
  "0002_melodic_lake": sql0002,
  "0003_stale_star_brand": sql0003,
  "0004_dapper_ozymandias": sql0004,
  "0005_redundant_giant_girl": sql0005,
  "0006_furry_tinkerer": sql0006,
  "0007_mushy_sunspot": sql0007,
  "0008_yellow_sister_grimm": sql0008,
  "0009_oval_ender_wiggin": sql0009,
  "0010_overrated_the_stranger": sql0010,
};

const DRIZZLE_MIGRATIONS_DDL = `
CREATE TABLE IF NOT EXISTS __drizzle_migrations (
  id integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  hash text NOT NULL,
  created_at numeric
);`;

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function applyPendingMigrations(): Promise<void> {
  const db = env.DB as D1Database;

  // Note: use prepare().run() (not exec()) — the emulated exec() statement
  // splitter trips over multiline DDL in some versions.
  await db.prepare(DRIZZLE_MIGRATIONS_DDL).run();
  const { results: appliedRows } = await db
    .prepare("SELECT hash FROM __drizzle_migrations")
    .all<{ hash: string }>();
  const appliedHashes = new Set(appliedRows.map((r) => r.hash));

  for (const entry of journal.entries) {
    const sql = SQL_BY_TAG[entry.tag];
    if (sql === undefined) {
      throw new Error(
        `test setup: migration "${entry.tag}" is in the journal but has no SQL ` +
          `imported in apps/api/test/setup.ts — add it to SQL_BY_TAG.`,
      );
    }
    const hash = await sha256Hex(sql);
    if (appliedHashes.has(hash)) continue;

    // Mirrors wrangler's `applyMigrationsToRelationalDatabase`: run each
    // statement of the migration file, then record it.
    const statements = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const statement of statements) {
      await db.prepare(statement).run();
    }
    await db
      .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)")
      .bind(hash, Date.now())
      .run();
  }
}

beforeAll(async () => {
  await applyPendingMigrations();
}, 30_000);