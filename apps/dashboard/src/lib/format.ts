/** Small, dependency-free formatting helpers shared across features. */

/** "3s ago", "5m ago", "2h ago" — for live-ish timestamps (ms since epoch). */
export function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 1000) return "just now";
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Countdown like "0:42" for a lease's remaining time (clamped at 0:00). */
export function countdown(expiresAt: number): string {
  const remaining = Math.max(0, expiresAt - Date.now());
  const totalSec = Math.floor(remaining / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Parse a possibly-ISO or epoch timestamp into ms. */
export function toMs(value: string | number | null | undefined): number {
  if (value == null) return 0;
  if (typeof value === "number") return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** Compact a scope into a short human label ("2 paths · exclusive"). */
export function scopeLabel(scope: {
  paths?: string[];
  symbols?: string[];
  regions?: unknown[];
  mode?: string;
}): string {
  const parts: string[] = [];
  const paths = scope.paths?.length ?? 0;
  const symbols = scope.symbols?.length ?? 0;
  const regions = scope.regions?.length ?? 0;
  if (paths) parts.push(`${paths} path${paths > 1 ? "s" : ""}`);
  if (symbols) parts.push(`${symbols} symbol${symbols > 1 ? "s" : ""}`);
  if (regions) parts.push(`${regions} region${regions > 1 ? "s" : ""}`);
  const target = parts.length ? parts.join(", ") : "no target";
  return scope.mode ? `${target} · ${scope.mode}` : target;
}

/** First N chars of a uuid-ish id. */
export function shortId(id: string, n = 8): string {
  return id.length > n ? id.slice(0, n) : id;
}
