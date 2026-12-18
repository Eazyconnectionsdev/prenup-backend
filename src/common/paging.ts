/** The most rows one page of a list may ask for. */
export const MAX_PAGE_SIZE = 100;

/**
 * Page number and page size from a list request's query string. The page is
 * at least 1 and the size between 1 and MAX_PAGE_SIZE, so a request cannot ask
 * for every row at once (a size of 0 means "no limit" to MongoDB) or for a
 * negative page.
 */
export function pageParams(
  page: unknown,
  limit: unknown,
  defaultLimit = 50,
): { page: number; limit: number } {
  const p = Math.floor(Number(page));
  const l = Math.floor(Number(limit));
  return {
    page: Number.isFinite(p) && p >= 1 ? p : 1,
    limit: Math.min(Number.isFinite(l) && l >= 1 ? l : defaultLimit, MAX_PAGE_SIZE),
  };
}
