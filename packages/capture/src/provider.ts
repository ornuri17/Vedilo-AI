// The capture interface from the architecture brief ("Capture"), its phase 1 implementation, and
// the helpers that turn one step into before-and-after evidence.

import type { Frame, Page, Request } from "playwright";
import type { A11ySnapshot, Environment, SettleResult, TreeDiff, Utterance } from "@vedilo/shared";
import { diffSnapshots } from "./diff.ts";
import { armSettle, DEFAULT_SETTLE_BUDGET_MS, disarmSettle, waitForSettle } from "./settle.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { stateOf } from "./states.ts";

export interface CaptureProvider {
  /** Normalized tree: role, name, states, focus, relations, semantic node keys. */
  snapshot(page: Page): Promise<A11ySnapshot>;
  /** Phase 2 only: collect what the screen reader says. */
  startListening?(page: Page): Promise<void>;
  utterances?(): Promise<Utterance[]>;
}

/** Phase 1 provider: Chrome's accessibility tree through CDP. */
export class ChromeTreeProvider implements CaptureProvider {
  async snapshot(page: Page): Promise<A11ySnapshot> {
    return (await captureTree(page)).snapshot;
  }
}

export interface StepCapture {
  before: CapturedTree;
  after: CapturedTree;
  diff: TreeDiff;
  settle: SettleResult;
}

/** How long a step waits for a new document its action started to load. */
export const NAVIGATION_LOAD_MS = 15_000;
const LOAD_POLL_MS = 50;

/**
 * Notes a navigation of the main frame that starts from now on: its request, and the commit of
 * the new document. A form submitted by a key press is sent as a task after the press returns, so
 * the request can come while the step waits for its signal or reads the tree (review of PR 302).
 */
function watchNavigation(page: Page) {
  const main = page.mainFrame();
  let requested = false;
  // The navigation on its way: requested, and neither committed nor failed yet.
  let pending: Request | null = null;
  const onRequest = (request: Request) => {
    if (request.isNavigationRequest() && request.frame() === main) {
      requested = true;
      pending = request;
    }
  };
  const onNavigated = (frame: Frame) => {
    if (frame === main) pending = null;
  };
  // A navigation that failed leaves the old document.
  const onFailed = (request: Request) => {
    if (request === pending) pending = null;
  };
  page.on("request", onRequest);
  page.on("framenavigated", onNavigated);
  page.on("requestfailed", onFailed);
  return {
    get started() {
      return requested;
    },
    /**
     * Waits for the new document: committed, then its readyState complete (Playwright's own wait
     * for "load" resolves at once on the old document before the commit). When the navigation
     * failed, the old document is what is read. False when no document was
     * complete within `timeoutMs`.
     */
    async loaded(timeoutMs = NAVIGATION_LOAD_MS): Promise<boolean> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && !page.isClosed()) {
        if (!pending) {
          const state = await main.evaluate("document.readyState").catch(() => null);
          if (state === "complete") return true;
        }
        await new Promise((resolve) => setTimeout(resolve, LOAD_POLL_MS));
      }
      return false;
    },
    stop() {
      page.off("request", onRequest);
      page.off("framenavigated", onNavigated);
      page.off("requestfailed", onFailed);
    },
  };
}

/**
 * Snapshots, performs `act`, waits for the step's signal, snapshots again and diffs. When `act`
 * throws, the watcher is stopped and the error is rethrown unchanged. When `act` starts a
 * navigation of the page (a button that submits its form), the step waits for the new document to
 * load and reads its tree instead, with the signal "navigation": an error of the old document,
 * gone mid-read, isn't the step's.
 */
export async function captureStep(
  page: Page,
  act: () => Promise<void>,
  options: { budgetMs?: number; retryBudgetMs?: number; before?: CapturedTree } = {},
): Promise<StepCapture> {
  const before = options.before ?? (await captureTree(page));
  await armSettle(page);
  const navigation = watchNavigation(page);
  const startedAt = Date.now();
  try {
    try {
      await act();
    } catch (error) {
      // The page may be gone or mid-navigation; the error that matters is the action's own.
      await disarmSettle(page).catch(() => undefined);
      throw error;
    }
    let settle: SettleResult | undefined;
    let after: CapturedTree | undefined;
    try {
      settle = await waitForSettle(page, { ...options, stopWhen: () => navigation.started });
      if (!navigation.started) after = await captureTree(page);
    } catch (error) {
      if (!navigation.started) throw error;
    }
    if (navigation.started) {
      // Read the new document once it is in. The old one may have gone while it was being read.
      if (!(await navigation.loaded())) throw new Error("the step's key press started a navigation whose page didn't load");
      after = await captureTree(page);
      settle = { signal: "navigation", elapsedMs: Date.now() - startedAt, budgetMs: settle?.budgetMs ?? options.budgetMs ?? DEFAULT_SETTLE_BUDGET_MS, retried: settle?.retried ?? false };
    }
    return { before, after: after!, diff: diffSnapshots(before.snapshot, after!.snapshot), settle: settle! };
  } finally {
    navigation.stop();
  }
}

/** The environment part of the observation contract, recorded for reproducibility, with the run state when one was applied. */
export async function captureEnvironment(page: Page, featureFlags: string[] = []): Promise<Environment> {
  const details = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));
  const state = stateOf(page);
  return {
    browser: page.context().browser()?.version() ?? "unknown",
    userAgent: details.userAgent,
    viewport: page.viewportSize() ?? { width: 0, height: 0 },
    locale: details.locale,
    timezone: details.timezone,
    featureFlags,
    ...(state ? { state } : {}),
  };
}
