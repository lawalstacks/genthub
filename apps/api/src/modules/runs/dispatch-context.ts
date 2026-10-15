import { coordinatorFor } from "../coordinator/coordinator.client";

/**
 * Dispatch context — the anti-divergence injection (P1 unit 3, SPEC §18.1).
 *
 * Two sources, deliberately split:
 * - **Living context** (origin of the idea, plan, decisions, lessons) is read
 *   from the coordinator DO's own SQLite — never D1. Rows are upserted and
 *   superseded by the coordinator as the batch evolves.
 * - **Siblings** are immutable ledger FACTS from D1: the other lanes in this
 *   repo (goal / scope / status), so the run knows what not to duplicate.
 *
 * D1 records exactly one thing about the pairing: `runs.contextVersion` — a
 * content-addressed pointer to the snapshot the run saw.
 */

/** A living-context row as stored in the coordinator DO. */
export interface ContextRow {
  key: string;
  value: string;
  updatedBy: string;
  updatedAt: number;
}

/** Another lane working in the same repo — a ledger fact, not living context. */
export interface Sibling {
  kind: "change" | "run";
  id: string;
  agent: string;
  goal: string;
  status: string;
  scope?: string[];
}

export interface DispatchContext {
  /** Rendered coordinator-memory block injected into the runner request. */
  context: string;
  siblings: Sibling[];
  /** Content-addressed snapshot id → runs.context_version. */
  version: string;
}

/** Hard cap so a runaway coordinator memory can never flood a prompt. */
const MAX_CONTEXT_CHARS = 8_000;

/** Render coordinator DO context rows into the injected prompt block. */
export function renderDispatchContext(rows: ContextRow[]): string {
  const parts = [
    "Shared batch context (coordinator memory — for facts, trust the ledger):",
  ];
  if (rows.length === 0) {
    parts.push("(empty — no coordinator context recorded yet)");
  }
  for (const row of [...rows].sort((a, b) => a.key.localeCompare(b.key))) {
    parts.push(`\n## ${row.key}\n${row.value}`);
  }
  let out = parts.join("\n");
  if (out.length > MAX_CONTEXT_CHARS) {
    out = `${out.slice(0, MAX_CONTEXT_CHARS)}\n… (context truncated)`;
  }
  return out;
}

/**
 * Content-addressed snapshot id: same rows + siblings → same version, any
 * change → new version. `v1:` prefixes the hash scheme for future migration.
 */
export async function contextVersion(
  rows: ContextRow[],
  siblings: Sibling[],
): Promise<string> {
  const payload = JSON.stringify({ rows, siblings });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(payload),
  );
  const hex = [...new Uint8Array(digest)]
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `v1:${hex}`;
}

/**
 * Active lanes in this repo besides the run being dispatched. Pure ledger
 * reads (D1) — the run itself has no change yet at dispatch time, and its
 * own queued row is excluded by id.
 */
async function fetchSiblings(env: Env, repoName: string, excludeRunId: string): Promise<Sibling[]> {
  const [changes, activeRuns] = await Promise.all([
    env.DB.prepare(
      `SELECT id, agent_id, intent, status, scope FROM changes
       WHERE repo_name = ? AND status NOT IN ('merged','cancelled')
       ORDER BY created_at DESC LIMIT 20`,
    )
      .bind(repoName)
      .all<{ id: string; agent_id: string | null; intent: string; status: string; scope: string }>(),
    env.DB.prepare(
      `SELECT id, agent_id, goal, status FROM runs
       WHERE repo_name = ? AND status IN ('queued','running','blocked') AND id != ?
       ORDER BY created_at DESC LIMIT 20`,
    )
      .bind(repoName, excludeRunId)
      .all<{ id: string; agent_id: string | null; goal: string; status: string }>(),
  ]);

  const siblings: Sibling[] = [];
  for (const c of changes.results) {
    let scope: string[] | undefined;
    try {
      const parsed = JSON.parse(c.scope) as { paths?: string[] };
      scope = Array.isArray(parsed.paths) ? parsed.paths : undefined;
    } catch {
      scope = undefined;
    }
    siblings.push({
      kind: "change",
      id: c.id,
      agent: c.agent_id ?? "(unknown)",
      goal: c.intent,
      status: c.status,
      scope,
    });
  }
  for (const r of activeRuns.results) {
    siblings.push({
      kind: "run",
      id: r.id,
      agent: r.agent_id ?? "(unassigned)",
      goal: r.goal,
      status: r.status,
    });
  }
  return siblings;
}

/**
 * Compose the dispatch snapshot: coordinator DO memory (living context) +
 * D1 ledger facts (siblings) + the content-addressed version id.
 *
 * The first dispatch of a repo seeds the `origin` row so every run — even
 * before a coordinator has spoken — knows where the idea came from.
 */
export async function composeDispatch(
  env: Env,
  args: { runId: string; repoName: string; taskId: string; goal: string },
  input: { paths: string[]; intent?: string; targetRef?: string },
): Promise<DispatchContext> {
  const coord = coordinatorFor(env, args.repoName);
  let rows = await coord.currentContext();

  if (!rows.some((r) => r.key === "origin")) {
    const origin =
      `Batch origin: task ${args.taskId} — "${args.goal}".\n` +
      `Lane: ${input.paths.join(", ") || "/"} (intent: ${input.intent ?? args.goal}) → ${input.targetRef ?? "main"}.`;
    await coord.upsertContext({ key: "origin", value: origin, updatedBy: "dispatch" });
    rows = await coord.currentContext();
  }

  const siblings = await fetchSiblings(env, args.repoName, args.runId);
  return {
    context: renderDispatchContext(rows),
    siblings,
    version: await contextVersion(rows, siblings),
  };
}

/**
 * Read-side snapshot for `genthub_show_context` (P1 unit 4): the SAME rows +
 * siblings + version a dispatched run sees — minus origin seeding, because a
 * read never mutates the coordinator's memory.
 */
export async function readContext(
  env: Env,
  repo: string,
): Promise<DispatchContext & { rows: ContextRow[] }> {
  const coord = coordinatorFor(env, repo);
  const rows = await coord.currentContext();
  const siblings = await fetchSiblings(env, repo, "");
  return {
    context: renderDispatchContext(rows),
    siblings,
    rows,
    version: await contextVersion(rows, siblings),
  };
}
