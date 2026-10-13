import { describe, expect, it } from "vitest";
import { leaseDecision, pruneExpiredLeases } from "../src/lease";
import type { Lease, Scope } from "@genthub/contracts";

const NOW = 1_000_000_000_000;

function mkLease(
  id: string,
  agentId: string,
  scope: Scope,
  opts: { expiresAt?: number } = {},
): Lease {
  return {
    id,
    changeId: `ch-${id}`,
    agentId,
    repoName: "acme/app",
    scope,
    grantedAt: NOW,
    expiresAt: opts.expiresAt ?? NOW + 60_000,
  };
}

const scope = (mode: Scope["mode"], paths: string[]): Scope => ({ mode, paths });

describe("leaseDecision", () => {
  it("grants an exclusive lease when nothing overlaps", () => {
    const active = [mkLease("l1", "agent-a", scope("exclusive", ["src/auth/"]))];
    expect(leaseDecision(active, scope("exclusive", ["src/billing/"]))).toEqual({ allowed: true });
  });

  it("denies an exclusive lease that overlaps any active lease (shared or exclusive)", () => {
    const active = [
      mkLease("l1", "agent-a", scope("shared", ["src/auth/"])),
      mkLease("l2", "agent-b", scope("exclusive", ["src/shared/"])),
    ];
    // Overlaps the shared holder
    expect(leaseDecision(active, scope("exclusive", ["src/auth/session.ts"]))).toEqual({
      allowed: false,
      holders: ["agent-a"],
      reason: "exclusive-overlap",
    });
    // Overlaps the exclusive holder
    expect(leaseDecision(active, scope("exclusive", ["src/shared/x.ts"]))).toEqual({
      allowed: false,
      holders: ["agent-b"],
      reason: "exclusive-overlap",
    });
  });

  it("denies an exclusive lease with deduplicated holders from multiple overlaps", () => {
    const active = [
      mkLease("l1", "agent-a", scope("exclusive", ["src/common/", "src/data/"])),
      mkLease("l2", "agent-b", scope("shared", ["src/data/"])),
    ];
    const d = leaseDecision(active, scope("exclusive", ["src/data/map.ts"]));
    expect(d.allowed).toBe(false);
    if (!d.allowed) {
      expect(d.holders).toEqual(["agent-a", "agent-b"]);
      expect(d.reason).toBe("exclusive-overlap");
    }
  });

  it("grants a shared lease that only overlaps other shared leases", () => {
    const active = [mkLease("l1", "agent-a", scope("shared", ["src/auth/"]))];
    expect(leaseDecision(active, scope("shared", ["src/auth/session.ts"]))).toEqual({
      allowed: true,
    });
  });

  it("denies a shared lease blocked by an exclusive holder only", () => {
    const active = [mkLease("l1", "agent-a", scope("exclusive", ["src/auth/"]))];
    expect(leaseDecision(active, scope("shared", ["src/auth/session.ts"]))).toEqual({
      allowed: false,
      holders: ["agent-a"],
      reason: "scope-overlap",
    });
  });

  it("grants a shared lease when overlaps are only with shared leases", () => {
    const active = [mkLease("l1", "agent-a", scope("shared", ["src/app/"]))];
    expect(leaseDecision(active, scope("shared", ["src/app/ui.ts"]))).toEqual({ allowed: true });
  });

  it("reports only exclusive holders when a shared request overlaps both kinds", () => {
    const active = [
      mkLease("l1", "agent-a", scope("shared", ["src/app/"])),
      mkLease("l2", "agent-b", scope("exclusive", ["src/app/ui.ts"])),
    ];
    const d = leaseDecision(active, scope("shared", ["src/app/"]));
    expect(d.allowed).toBe(false);
    if (!d.allowed) {
      expect(d.holders).toEqual(["agent-b"]);
    }
  });

  it("is a pure function — does not mutate its inputs", () => {
    const active = [mkLease("l1", "agent-a", scope("exclusive", ["src/auth/"]))];
    const snapshot = JSON.stringify(active);
    leaseDecision(active, scope("shared", ["src/auth/"]));
    expect(JSON.stringify(active)).toBe(snapshot);
  });
});

describe("pruneExpiredLeases", () => {
  it("drops expired and boundary-expired leases, keeps live ones", () => {
    const leases = [
      mkLease("live", "a", scope("exclusive", ["x/"]), { expiresAt: NOW + 5_000 }),
      mkLease("dead", "b", scope("exclusive", ["y/"]), { expiresAt: NOW - 1 }),
      mkLease("boundary", "c", scope("exclusive", ["z/"]), { expiresAt: NOW }),
    ];
    const pruned = pruneExpiredLeases(leases, NOW);
    expect(pruned.map((l) => l.id)).toEqual(["live"]);
  });
});