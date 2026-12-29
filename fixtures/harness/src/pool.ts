// Runs fixture pages a few at a time. Each page has its own browser context, so pointer, focus and
// clipboard don't cross pages; the hover probe spends most of a page's time waiting for content to
// appear, and one page at a time made the suite four times longer (issue #145).

/** How many pages run at once unless the caller says otherwise. */
export const DEFAULT_JOBS = 4;

/**
 * Calls `run` on every item with at most `jobs` calls in flight, and resolves with the results in
 * the order of `items`, whatever order the calls finish in. It rejects with the first error, after
 * the calls in flight have settled, and starts no new call once one has failed.
 */
export async function mapPool<T, R>(items: readonly T[], jobs: number, run: (item: T, index: number) => Promise<R>): Promise<R[]> {
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error(`jobs must be a whole number of at least 1, not ${jobs}`);
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await run(items[index]!, index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: Math.min(jobs, items.length) }, worker));
  const rejected = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
  if (rejected) throw rejected.reason;
  return results;
}
