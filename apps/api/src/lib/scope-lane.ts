import type { Scope } from "@genthub/contracts";
import { normalizePath } from "@genthub/core";

/**
 * True if every path/symbol/region file in `scope` is contained in at least one
 * lane prefix ("the agent's lane: what it can do"). Empty lane = unrestricted.
 */
export function scopeWithinLane(
  scope: Scope,
  lane: string[],
): { ok: boolean; offending: string[] } {
  const lanes = lane.map(normalizePath).filter(Boolean);
  if (lanes.length === 0) return { ok: true, offending: [] };

  const claims = [
    ...(scope.paths ?? []),
    ...(scope.symbols ?? []).map((s) => s.split("#")[0] ?? s),
    ...(scope.regions ?? []).map((r) => r.file),
  ]
    .map(normalizePath)
    .filter(Boolean);

  const offending = claims.filter(
    (c) =>
      !lanes.some(
        (l) => l === "/" || c === l || c.startsWith(l + "/"),
      ),
  );
  return { ok: offending.length === 0, offending };
}
