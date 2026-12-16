// Supabase returns at most 1,000 rows per request, and a long `.in(...)`
// list of IDs makes the request URL too long. These helpers read big lists
// in pieces so the site has no fixed cap on how many games it can show.

type Result<T> = {
  data: T[] | null;
  error: { message: string; code?: string } | null;
};

export const PAGE_SIZE = 1000; // Supabase's default max rows per request
const IDS_PER_REQUEST = 150; // keeps `.in("game_id", ...)` URLs short

/**
 * Reads every row of a query, 1,000 at a time. The query must be ordered
 * by something unique (add the id as a tie-breaker) so pages don't overlap.
 */
export async function readAllPages<T>(
  page: (from: number, to: number) => PromiseLike<Result<T>>,
): Promise<Result<T>> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const res = await page(from, from + PAGE_SIZE - 1);
    if (res.error) return { data: rows, error: res.error };
    const got = res.data ?? [];
    rows.push(...got);
    if (got.length < PAGE_SIZE) return { data: rows, error: null };
  }
}

/**
 * Runs a `.in(...)` query in groups of IDs and joins the results. Each group
 * must return fewer than 1,000 rows; wrap the query in readAllPages if it
 * could return more.
 */
export async function readByIds<T>(
  ids: string[],
  query: (someIds: string[]) => PromiseLike<Result<T>>,
): Promise<Result<T>> {
  const groups: string[][] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_REQUEST) {
    groups.push(ids.slice(i, i + IDS_PER_REQUEST));
  }
  const results = await Promise.all(groups.map((g) => query(g)));
  return {
    data: results.flatMap((r) => r.data ?? []),
    error: results.find((r) => r.error)?.error ?? null,
  };
}
