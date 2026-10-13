import type { Lease, LeaseDecision, Scope } from "@genthub/contracts";
import { scopesOverlap } from "./scope";

/**
 * Decide whether a requested scope may be leased against the set of active
 * leases.
 *
 * Rules:
 * - An exclusive scope overlaps any active lease touching the same regions.
 * - A shared scope only conflicts with exclusive leases; shared+shared is allowed.
 * - On denial, returns the holder agentIds so the requester can negotiate.
 *
 * Pure function — the coordinator Durable Object calls this inside its
 * single-threaded execution, so the decision + persist is atomic (G8).
 */
export function leaseDecision(
  activeLeases: Lease[],
  requestedScope: Scope,
): LeaseDecision {
  const overlapping = activeLeases.filter((l) => scopesOverlap(l.scope, requestedScope));

  if (requestedScope.mode === "exclusive") {
    // Exclusive claims must not overlap anything, shared or exclusive.
    if (overlapping.length > 0) {
      return {
        allowed: false,
        holders: [...new Set(overlapping.map((l) => l.agentId))],
        reason: "exclusive-overlap",
      };
    }
    return { allowed: true };
  }

  // Shared claims collide only with exclusive holders.
  const blocking = overlapping.filter((l) => l.scope.mode === "exclusive");
  if (blocking.length > 0) {
    return {
      allowed: false,
      holders: [...new Set(blocking.map((l) => l.agentId))],
      reason: "scope-overlap",
    };
  }
  return { allowed: true };
}

/** Expire leases that outlived their TTL (used by the coordinator alarm path). */
export function pruneExpiredLeases(leases: Lease[], now: number): Lease[] {
  return leases.filter((l) => l.expiresAt > now);
}