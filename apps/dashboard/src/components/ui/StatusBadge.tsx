import { Badge } from "@cloudflare/kumo";
import type { BadgeVariant } from "@cloudflare/kumo";

/** Map a lifecycle status to a semantic badge variant. */
function statusVariant(status: string): BadgeVariant {
  const s = status.toLowerCase();
  if (["merged", "done", "complete", "completed", "active", "granted", "approved", "success", "validated"].includes(s)) {
    return "success";
  }
  if (["failed", "blocked", "denied", "abandoned", "expired", "rejected", "error", "conflicted"].includes(s)) {
    return "error";
  }
  if (["pending", "declared", "leased", "waiting", "queued", "in_review", "in-progress"].includes(s)) {
    return "warning";
  }
  if (["pushed"].includes(s)) {
    return "info";
  }
  return "secondary";
}

export function StatusBadge({ status }: { status: string }) {
  return <Badge variant={statusVariant(status)}>{status.replace(/_/g, " ")}</Badge>;
}

/** Coordinator event type → badge variant (lease.granted, lease.denied, …). */
function eventVariant(type: string): BadgeVariant {
  if (type.includes("granted") || type.includes("acquired") || type.includes("released")) return "success";
  if (type.includes("denied") || type.includes("conflict")) return "error";
  if (type.includes("expired") || type.includes("reclaimed")) return "warning";
  if (type.includes("declared") || type.includes("created")) return "info";
  return "secondary";
}

export function EventBadge({ type }: { type: string }) {
  return <Badge variant={eventVariant(type)}>{type}</Badge>;
}
