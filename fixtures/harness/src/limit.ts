// A time limit on each fixture page (issue #237). Without one, a page stuck in a probe held its CI
// step until the whole job was cancelled, and the cancel named no step and no page. A page that runs
// past the limit is stopped: its signal aborts, so the caller closes its browser contexts, and the
// page is reported by fixture id and state. The other pages go on, so one run names every page that
// hangs, and the caller then fails the run (decision 237-ci-step-limits).

import { mapPool } from "./pool.ts";

/**
 * The default limit, in seconds. The slowest page takes about 31 s alone and about a minute with
 * four pages at once in each of three states on a CI runner; the fixture step's own limit is 15 minutes.
 */
export const DEFAULT_PAGE_LIMIT_S = 300;

/** A page that ran past its limit and was stopped. */
export class PageLimitError extends Error {
  readonly fixture: string;
  /** The run state's id, or the viewport for a run without one. */
  readonly at: string;
  readonly limitMs: number;
  constructor(fixture: string, at: string, limitMs: number) {
    super(`${fixture} at ${at} ran past the page limit of ${limitMs / 1000} s and was stopped`);
    this.name = "PageLimitError";
    this.fixture = fixture;
    this.at = at;
    this.limitMs = limitMs;
  }
}

/**
 * Resolves or rejects as `run` does, unless `run` is still going after `limitMs`: then the signal
 * `run` was given aborts with a PageLimitError, and the returned promise rejects with it at once.
 * A late rejection of a stopped run is dropped, since nothing waits for it any more.
 */
export async function withPageLimit<R>(page: { fixture: string; at: string }, limitMs: number, run: (signal: AbortSignal) => Promise<R>): Promise<R> {
  const controller = new AbortController();
  const running = Promise.resolve().then(() => run(controller.signal));
  running.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new PageLimitError(page.fixture, page.at, limitMs);
      controller.abort(error);
      reject(error);
    }, limitMs);
  });
  try {
    return await Promise.race([running, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export interface PageLimitOptions {
  jobs: number;
  at: string;
  limitMs: number;
  /** Told about each stopped page as it stops. */
  onStopped?(error: PageLimitError): void;
}

/**
 * mapPool over the fixture pages with the limit on each one. A stopped page has no result, and the
 * pages after it still run; any other error rejects as in mapPool.
 */
export async function mapPagesWithLimit<R>(ids: readonly string[], options: PageLimitOptions, run: (id: string, signal: AbortSignal) => Promise<R>): Promise<{ results: (R | undefined)[]; stopped: PageLimitError[] }> {
  const stopped: PageLimitError[] = [];
  const results = await mapPool(ids, options.jobs, async (id) => {
    try {
      return await withPageLimit({ fixture: id, at: options.at }, options.limitMs, (signal) => run(id, signal));
    } catch (error) {
      if (!(error instanceof PageLimitError)) throw error;
      stopped.push(error);
      options.onStopped?.(error);
      return undefined;
    }
  });
  return { results, stopped };
}
