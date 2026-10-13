/** Minimal class-name joiner (kept local so UI primitives don't depend on library internals). */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
