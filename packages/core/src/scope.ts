import type { RegionScope, Scope } from "@genthub/contracts";

/** Path prefix pairs that overlap ("src/auth/" covers "src/auth/session.ts"). */
export function normalizePath(p: string): string {
  return p.trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

/**
 * True if two path claims overlap. We model paths as prefixes: a claim on
 * "src/auth" conflicts with a claim on "src/auth/session.ts".
 *
 * TODO(Phase 3): support glob patterns (src/auth/*.ts) and gitignore semantics.
 */
export function pathsOverlap(a: string[], b: string[]): boolean {
  const pa = a.map(normalizePath).filter(Boolean);
  const pb = b.map(normalizePath).filter(Boolean);
  for (const x of pa) {
    for (const y of pb) {
      if (x === y) return true;
      if (x.startsWith(y + "/") || y.startsWith(x + "/")) return true;
    }
  }
  return false;
}

/** True if two symbol claims name the same qualified symbol. */
export function symbolsOverlap(a: string[], b: string[]): boolean {
  const sa = new Set(a);
  return b.some((s) => sa.has(s));
}

/** True if two region claims overlap in the same file. */
export function regionsOverlap(a: RegionScope[], b: RegionScope[]): boolean {
  for (const ra of a) {
    for (const rb of b) {
      if (ra.file !== rb.file) continue;
      // If either has no bounds, treat as claiming the whole file.
      const astart = ra.start ?? 0;
      const aend = ra.end ?? Number.POSITIVE_INFINITY;
      const bstart = rb.start ?? 0;
      const bend = rb.end ?? Number.POSITIVE_INFINITY;
      if (astart < bend && bstart < aend) return true;
    }
  }
  return false;
}

/**
 * True if two scopes overlap in any dimension. This is the pure predicate
 * the coordinator and push-time validation both rely on (G3 — predict, then verify).
 */
export function scopesOverlap(a: Scope, b: Scope): boolean {
  return (
    pathsOverlap(a.paths ?? [], b.paths ?? []) ||
    symbolsOverlap(a.symbols ?? [], b.symbols ?? []) ||
    regionsOverlap(a.regions ?? [], b.regions ?? [])
  );
}

/**
 * Canonical, deduplicated view of a scope. Stable sets are the set memberships
 * used for equality/locking comparisons.
 */
export function canonicalScope(scope: Scope): {
  paths: string[];
  symbols: string[];
  regions: RegionScope[];
  mode: Scope["mode"];
} {
  return {
    paths: [...new Set((scope.paths ?? []).map(normalizePath).filter(Boolean))],
    symbols: [...new Set(scope.symbols ?? [])],
    regions: [...new Set(scope.regions ?? [])],
    mode: scope.mode,
  };
}