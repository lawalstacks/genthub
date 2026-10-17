import { describe, expect, it } from "vitest";
import {
  canonicalScope,
  normalizePath,
  pathsOverlap,
  regionsOverlap,
  scopesOverlap,
  symbolsOverlap,
  wildcardPaths,
} from "../src/scope";
import type { RegionScope, Scope } from "@genthub/contracts";

describe("normalizePath", () => {
  it("strips leading ./ and trailing slashes", () => {
    expect(normalizePath("./src/auth/")).toBe("src/auth");
    expect(normalizePath("src/auth//")).toBe("src/auth");
  });

  it("strips leading slashes — /src/auth and src/auth are one claim", () => {
    expect(normalizePath("/src/auth")).toBe("src/auth");
    expect(normalizePath("/src/auth/")).toBe("src/auth");
    expect(normalizePath("//src/auth")).toBe("src/auth");
  });

  it("trims whitespace and preserves the whole-repo root claim", () => {
    expect(normalizePath("  src/auth  ")).toBe("src/auth");
    expect(normalizePath("/")).toBe("/");
    expect(normalizePath("///")).toBe("/");
  });
});

describe("pathsOverlap", () => {
  it("is true for exact matches", () => {
    expect(pathsOverlap(["src/auth/session.ts"], ["src/auth/session.ts"])).toBe(true);
  });

  it("is true across a leading slash (the same corner spelled two ways)", () => {
    expect(pathsOverlap(["/src/api"], ["src/api"])).toBe(true);
    expect(pathsOverlap(["/src/api/videos.ts"], ["src/api"])).toBe(true);
  });

  it("is true for directory-prefix claims (both directions)", () => {
    expect(pathsOverlap(["src/auth/"], ["src/auth/session.ts"])).toBe(true);
    expect(pathsOverlap(["src/auth/session.ts"], ["src/auth/"])).toBe(true);
  });

  it("is true when the root claim conflicts with any other claim", () => {
    expect(pathsOverlap(["/"], ["src/auth/session.ts"])).toBe(true);
    expect(pathsOverlap(["src/billing/"], ["/"])).toBe(true);
    expect(pathsOverlap(["/"], ["/"])).toBe(true);
  });

  it("is false for sibling directories", () => {
    expect(pathsOverlap(["src/auth/"], ["src/billing/"])).toBe(false);
    expect(pathsOverlap(["src/auth/session.ts"], ["src/auth/tokens.ts"])).toBe(false);
  });

  it("is false when either side is empty after normalization", () => {
    expect(pathsOverlap([""], ["src/auth/"])).toBe(false);
    expect(pathsOverlap([], [])).toBe(false);
  });

  it("is true when a file claim is a prefix-extension of another file claim", () => {
    // "src/auth" is a pathological path claim; it still shadows anything under it
    expect(pathsOverlap(["src/auth"], ["src/auth/middleware.ts"])).toBe(true);
  });
});

describe("symbolsOverlap", () => {
  it("is true when a qualified symbol is claimed by both", () => {
    expect(
      symbolsOverlap(["src/auth/session.ts#refreshToken"], ["src/auth/session.ts#refreshToken"]),
    ).toBe(true);
  });

  it("is false for disjoint symbol sets", () => {
    expect(
      symbolsOverlap(["src/a.ts#foo"], ["src/b.ts#bar"]),
    ).toBe(false);
  });

  it("is true on partial intersection", () => {
    expect(
      symbolsOverlap(["src/a.ts#foo", "src/a.ts#bar"], ["src/a.ts#bar", "src/c.ts#baz"]),
    ).toBe(true);
  });
});

describe("regionsOverlap", () => {
  const r = (file: string, start?: number, end?: number): RegionScope => ({ file, start, end });

  it("is true for overlapping ranges in the same file", () => {
    expect(regionsOverlap([r("a.ts", 10, 20)], [r("a.ts", 15, 25)])).toBe(true);
  });

  it("is false for adjacent-but-not-touching ranges", () => {
    expect(regionsOverlap([r("a.ts", 10, 20)], [r("a.ts", 20, 30)])).toBe(false);
  });

  it("is false for ranges in different files", () => {
    expect(regionsOverlap([r("a.ts", 10, 20)], [r("b.ts", 10, 20)])).toBe(false);
  });

  it("treats unbounded regions as whole-file claims", () => {
    expect(regionsOverlap([r("a.ts")], [r("a.ts", 100, 200)])).toBe(true);
    expect(regionsOverlap([r("a.ts", 100, 200)], [r("b.ts")])).toBe(false);
  });

  it("handles start-only claims (end unbounded)", () => {
    expect(regionsOverlap([r("a.ts", 50)], [r("a.ts", 60, 70)])).toBe(true);
  });
});

describe("scopesOverlap", () => {
  const scope = (mode: Scope["mode"], paths?: string[], regions?: RegionScope[]): Scope => ({
    mode,
    paths,
    regions,
  });

  it("detects path overlap across modes", () => {
    expect(scopesOverlap(scope("exclusive", ["src/auth/"]), scope("shared", ["src/auth/session.ts"])))
      .toBe(true);
  });

  it("detects region overlap", () => {
    expect(
      scopesOverlap(
        scope("exclusive", undefined, [{ file: "a.ts", start: 1, end: 10 }]),
        scope("shared", undefined, [{ file: "a.ts", start: 5, end: 15 }]),
      ),
    ).toBe(true);
  });

  it("returns false for fully disjoint scopes", () => {
    expect(
      scopesOverlap(
        scope("exclusive", ["src/auth/"], [{ file: "a.ts", start: 1, end: 5 }]),
        scope("shared", ["src/billing/"], [{ file: "b.ts", start: 1, end: 5 }]),
      ),
    ).toBe(false);
  });

  it("is symmetric", () => {
    const a = scope("exclusive", ["src/auth/"]);
    const b = scope("shared", ["src/auth/session.ts"]);
    expect(scopesOverlap(a, b)).toBe(scopesOverlap(b, a));
  });
});

describe("canonicalScope", () => {
  it("dedupes and normalizes paths", () => {
    const c = canonicalScope({
      mode: "exclusive",
      paths: ["./src/auth/", "src/auth/", "src/auth", "", "src/billing"],
    });
    expect(c.paths.sort()).toEqual(["src/auth", "src/billing"]);
  });

  it("dedupes symbols and preserves regions as-given", () => {
    const c = canonicalScope({
      mode: "shared",
      symbols: ["a.ts#x", "a.ts#x", "b.ts#y"],
      regions: [{ file: "a.ts" }],
    });
    expect(c.symbols).toEqual(["a.ts#x", "b.ts#y"]);
    expect(c.regions).toEqual([{ file: "a.ts" }]);
  });

  it("preserves mode", () => {
    expect(canonicalScope({ mode: "shared" }).mode).toBe("shared");
  });
});
describe("wildcardPaths", () => {
  it("names the glob-looking paths (run 9230e234: scope '*' stranded a merge)", () => {
    expect(wildcardPaths(["*"])).toEqual(["*"]);
    expect(wildcardPaths(["src/**", "docs/*.md", "ok/path"])).toEqual(["src/**", "docs/*.md"]);
    expect(wildcardPaths(["file[1].ts", "what?.ts"])).toEqual(["file[1].ts", "what?.ts"]);
  });

  it("leaves real prefixes alone — / is the whole repo, not a wildcard", () => {
    expect(wildcardPaths(["/", "src/api", "README.md"])).toEqual([]);
    expect(wildcardPaths([])).toEqual([]);
    expect(wildcardPaths(["*"])).not.toEqual([]);
  });
});
