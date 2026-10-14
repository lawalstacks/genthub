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
  if (["pending", "declared", "leased", "waiting", "queued", "running", "in_review", "in-progress"].includes(s)) {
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

/** Work-activity step → badge variant (editing, planning, tests, …). */
function activityVariant(type: string): BadgeVariant {
  const t = type.toLowerCase();
  if (["done", "merged", "pushed", "commit", "complete", "completed"].includes(t)) {
    return "success";
  }
  if (["blocked", "failed", "error", "conflict"].includes(t)) {
    return "error";
  }
  if (["editing", "tests", "cloned", "claimed"].includes(t)) {
    return "info";
  }
  if (["planning", "note"].includes(t)) {
    return "warning";
  }
  return "secondary";
}

export function ActivityBadge({ type }: { type: string }) {
  return <Badge variant={activityVariant(type)}>{type.replace(/_/g, " ")}</Badge>;
}
