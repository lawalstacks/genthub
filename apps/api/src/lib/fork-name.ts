/**
 * Human-readable, deterministic names for per-run fork repos.
 *
 * Old scheme was `run-<32 hex>` — opaque, and indistinguishable from real
 * repos in any listing. New scheme names the fork after what it is a fork of
 * and who is working in it:
 *
 *   <agent>-fork-<repo>-<run12>    (agent known at dispatch)
 *   fork-<repo>-<run12>            (fresh per-run identity, agent not yet known)
 *
 * The run id stays in the name, so a retried dispatch still resolves to the
 * same fork (same determinism the old scheme had). Names are ordinary repo
 * names: lowercase alphanumeric + dashes, ≤128 chars (REPO_NAME_RE).
 */

const MAX_LEN = 128;
const RUN_CHARS = 12;

/** Lowercase, replace anything else with dashes, collapse and trim. */
function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function forkNameFor(input: {
  repoName: string;
  agentId?: string | null;
  runId: string;
}): string {
  const run = slug(input.runId).replace(/-/g, "").slice(0, RUN_CHARS) || "run";
  const agent = input.agentId ? slug(input.agentId) : "";
  const repo = slug(input.repoName) || "repo";

  const head = [agent, "fork", repo].filter(Boolean).join("-");
  const suffix = `-${run}`;
  // Truncate the repo part, never the agent or the run suffix: identity and
  // uniqueness survive, the long middle gives way.
  const maxHead = MAX_LEN - suffix.length;
  const trimmed =
    head.length > maxHead ? head.slice(0, maxHead).replace(/-+$/g, "") : head;

  const name = `${trimmed}${suffix}`;
  return /^[a-z0-9]/.test(name) ? name : `r-${name}`.slice(0, MAX_LEN);
}
