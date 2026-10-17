import type { RegionScope, Scope } from "@genthub/contracts";

/**
 * Normalize a path claim:
 * - strips leading "./", leading slashes (git paths never have them) and
 *   trailing slashes — "/src/api/", "./src/api" and "src/api" are one claim,
 * - preserves "/" (the whole-repo claim) as "/" — it must NOT collapse to "".
 */
export function normalizePath(p: string): string {
  const t = p.trim();
  if (/^\/+$/.test(t)) return "/";
  return t.replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
}

/**
 * True if two path claims overlap. We model paths as prefixes: a claim on
 * "src/auth" conflicts with a claim on "src/auth/session.ts".
 *
 * A claim on "/" means "the whole repo" and conflicts with every other claim.
 *
 * TODO(Phase 3): support glob patterns (src/auth/*.ts) and gitignore semantics.
 */
export function pathsOverlap(a: string[], b: string[]): boolean {
  const pa = a.map(normalizePath).filter(Boolean);
  const pb = b.map(normalizePath).filter(Boolean);
  for (const x of pa) {
    for (const y of pb) {
      if (x === "/" || y === "/") return true;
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
 * Partition a pushed commit's changed paths against the scope an agent leased.
 *
 * This is the verifier half of the invitation model: a lease is a *promise*
 * about what an agent will touch, and this checks the promise against the
 * reality of the diff. Path containment is prefix-based, matching
 * {@link pathsOverlap}, and files named by `regions` are allowed too.
 *
 * A scope that constrains only symbols cannot be checked against a path list
 * (that needs an AST), so we report `verifiable: false` rather than pretending
 * the diff passed.
 */
export function partitionPathsByScope(
  changedPaths: string[],
  scope: Scope,
): { inScope: string[]; outOfScope: string[]; verifiable: boolean } {
  const allowed = [
    ...(scope.paths ?? []),
    ...(scope.regions ?? []).map((r) => r.file),
  ]
    .map(normalizePath)
    .filter(Boolean);

  const verifiable = allowed.length > 0;
  const inScope: string[] = [];
  const outOfScope: string[] = [];

  for (const raw of changedPaths) {
    const p = normalizePath(raw);
    if (!p) continue;
    if (verifiable && !pathsOverlap([p], allowed)) outOfScope.push(p);
    else inScope.push(p);
  }

  return { inScope, outOfScope, verifiable };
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

/**
 * Glob characters are not paths. genthub scopes are exact prefixes — "/" is
 * the whole repo, and there are no wildcards — so a `*` that slips through
 * becomes a file literally named "*", and the plan check then rejects every
 * real file against it (run 9230e234: scope "*" stranded the notes-api merge
 * with `invalid_plan: out-of-scope path: package.json (declared: *)`).
 * Named and shared so both input gates — declare and dispatch — fail fast
 * with the same teaching answer instead of granting a lease on nonsense.
 */
export function wildcardPaths(paths: string[]): string[] {
  return (paths ?? []).filter((p) => /[*?[\]]/.test(p));
}