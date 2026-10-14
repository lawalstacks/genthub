/**
 * Small JSON helpers for columns that store a stringified list. We keep the
 * parse total: a corrupt or NULL column degrades to an empty array rather than
 * throwing inside a request.
 */
export function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}
