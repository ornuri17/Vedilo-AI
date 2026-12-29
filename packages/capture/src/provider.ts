// The capture interface from the architecture brief ("Capture"), its phase 1 implementation, and
// the helpers that turn one step into before-and-after evidence.

import type { Page } from "playwright";
import type { A11ySnapshot, Environment, SettleResult, TreeDiff, Utterance } from "@ally-ai/shared";
import { diffSnapshots } from "./diff.ts";
import { armSettle, disarmSettle, waitForSettle } from "./settle.ts";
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

/**
 * Snapshots, performs `act`, waits for the step's signal, snapshots again and diffs. When `act`
 * throws, the watcher is stopped and the error is rethrown unchanged.
 */
export async function captureStep(
  page: Page,
  act: () => Promise<void>,
  options: { budgetMs?: number; retryBudgetMs?: number; before?: CapturedTree } = {},
): Promise<StepCapture> {
  const before = options.before ?? (await captureTree(page));
  await armSettle(page);
  try {
    await act();
  } catch (error) {
    // The page may be gone or mid-navigation; the error that matters is the action's own.
    await disarmSettle(page).catch(() => undefined);
    throw error;
  }
  const settle = await waitForSettle(page, options);
  const after = await captureTree(page);
  return { before, after, diff: diffSnapshots(before.snapshot, after.snapshot), settle };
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
