import { useState } from "react";

/** Rows shown per page in list tables. */
export const PER_PAGE = 8;

/**
 * Client-side pagination for a list. Returns the current page (clamped so a
 * shrinking list never leaves us stranded on an empty page), a setter, and the
 * slice of items to render. Pair with <TablePagination />.
 */
export function usePaged<T>(items: T[], perPage = PER_PAGE) {
  const [rawPage, setPage] = useState(1);
  const totalCount = items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / perPage));
  const page = Math.min(Math.max(1, rawPage), totalPages);
  const start = (page - 1) * perPage;
  const slice = items.slice(start, start + perPage);

  return { page, setPage, slice, totalCount, perPage } as const;
}
