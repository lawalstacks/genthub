import type { Scope } from "@genthub/contracts";
import { normalizePath } from "@genthub/core";

/** One parsed lane entry: a path prefix, optionally fenced to a single repo. */
interface LaneEntry {
  /** null = applies to every repo; otherwise the single repo it is fenced to. */
  repo: string | null;
  /** Path prefix inside the repo ("/" = the whole repo). */
  prefix: string;
}

/**
 * Parse a lane entry. An entry is either a bare path prefix that applies to
 * every repo ("docs/") or repo-qualified with a single colon ("demo-repo:docs/"),
 * which fences the agent to that one repo. An empty path part after the colon
 * ("demo-repo:" / "demo-repo:/") means the whole of that repo. Blank or
 * malformed entries are dropped, never widened to "everything".
 */
function parseLaneEntry(entry: string): LaneEntry | null {
  const colon = entry.indexOf(":");
  if (colon === -1) {
    const prefix = normalizePath(entry);
    return prefix ? { repo: null, prefix } : null;
  }
  const repo = entry.slice(0, colon).trim();
  if (!repo) return null;
  return { repo, prefix: normalizePath(entry.slice(colon + 1)) || "/" };
}

/**
 * True if every path/symbol/region file in `scope` is contained in at least one
 * lane prefix ("the agent's lane: what it can do"). Empty lane = unrestricted.
 *
 * A repo-qualified entry only matches the repo of the declare; when the caller
 * does not pass a repo at all, such an entry matches nothing — a fence we
 * cannot verify against a repo is refused, never assumed.
 */
export function scopeWithinLane(
  scope: Scope,
  lane: string[],
  repoName?: string,
): { ok: boolean; offending: string[] } {
  const entries = lane
    .map(parseLaneEntry)
    .filter((e): e is LaneEntry => e !== null);
  if (entries.length === 0) return { ok: true, offending: [] };

  const claims = [
    ...(scope.paths ?? []),
    ...(scope.symbols ?? []).map((s) => s.split("#")[0] ?? s),
    ...(scope.regions ?? []).map((r) => r.file),
  ]
    .map(normalizePath)
    .filter(Boolean);

  const offending = claims.filter(
    (c) =>
      !entries.some(
        (e) =>
          (e.repo === null || e.repo === repoName) &&
          (e.prefix === "/" || c === e.prefix || c.startsWith(e.prefix + "/")),
      ),
  );
  return { ok: offending.length === 0, offending };
}
