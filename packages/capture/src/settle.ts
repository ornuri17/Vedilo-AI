// Waits for a step's own signal, never for network idle (architecture brief, "Step loop", step 4).
// A read-only MutationObserver watches for aria-invalid changes, live-region content, aria-busy
// clearing and focus moves. While anything on the page is aria-busy="true", the step is not settled.
// The step settles as soon as a signal arrives and the page has been quiet briefly. If the budget
// runs out, the wait is retried once with a longer budget, to rule out a slow environment.

import type { Page } from "playwright";
import type { SettleResult } from "@vedilo/shared";

export const DEFAULT_SETTLE_BUDGET_MS = 1500;
export const DEFAULT_RETRY_BUDGET_MS = 4000;
const QUIET_AFTER_SIGNAL_MS = 100;
const QUIET_AFTER_DOM_CHANGE_MS = 300;
const POLL_MS = 25;

type Signal = NonNullable<SettleResult["signal"]>;
const STRONG: Signal[] = ["aria-invalid", "live-region", "busy-cleared", "focus"];

const ARM = `(() => {
  const previous = window.__vediloSettle;
  if (previous) previous.stop();
  const state = { events: [], lastMutation: 0 };
  const live = '[aria-live]:not([aria-live="off"]),[role="alert"],[role="status"],[role="log"]';
  const push = (signal) => state.events.push({ signal, at: performance.now() });
  const observer = new MutationObserver((records) => {
    state.lastMutation = performance.now();
    for (const record of records) {
      if (record.type === "attributes" && record.attributeName === "aria-invalid") push("aria-invalid");
      else if (record.type === "attributes" && record.attributeName === "aria-busy") {
        if (record.target.getAttribute("aria-busy") !== "true") push("busy-cleared");
      } else {
        const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        push(element && element.closest(live) ? "live-region" : "dom");
      }
    }
  });
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  const onFocus = () => push("focus");
  document.addEventListener("focusin", onFocus, true);
  state.stop = () => { observer.disconnect(); document.removeEventListener("focusin", onFocus, true); };
  window.__vediloSettle = state;
})()`;

const READ = `(() => {
  const state = window.__vediloSettle;
  if (!state) return null;
  return {
    signals: state.events.map((event) => event.signal),
    busy: document.querySelector('[aria-busy="true"]') !== null,
    sinceMutation: state.lastMutation ? performance.now() - state.lastMutation : Infinity,
  };
})()`;

/** Starts watching. Call immediately before the step's action. */
export async function armSettle(page: Page): Promise<void> {
  await page.evaluate(ARM);
}

/** Stops watching without waiting: for a step whose action threw. */
export async function disarmSettle(page: Page): Promise<void> {
  await page.evaluate("window.__vediloSettle && window.__vediloSettle.stop()");
}

async function waitWithin(page: Page, budgetMs: number, startedAt: number, stopWhen: () => boolean): Promise<Signal | null> {
  while (Date.now() - startedAt < budgetMs && !stopWhen()) {
    const state = (await page.evaluate(READ)) as { signals: Signal[]; busy: boolean; sinceMutation: number } | null;
    if (state && !state.busy) {
      const strong = state.signals.find((signal) => STRONG.includes(signal));
      if (strong && state.sinceMutation >= QUIET_AFTER_SIGNAL_MS) return strong;
      if (!strong && state.signals.includes("dom") && state.sinceMutation >= QUIET_AFTER_DOM_CHANGE_MS) return "dom";
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}

/**
 * Waits for the signal armed by `armSettle`, retrying once with the longer budget on timeout.
 * `stopWhen` ends the wait early, with no signal and no retry: the step has another signal (a
 * navigation its action started).
 */
export async function waitForSettle(
  page: Page,
  { budgetMs = DEFAULT_SETTLE_BUDGET_MS, retryBudgetMs = DEFAULT_RETRY_BUDGET_MS, stopWhen = () => false }: { budgetMs?: number; retryBudgetMs?: number; stopWhen?: () => boolean } = {},
): Promise<SettleResult> {
  const startedAt = Date.now();
  let signal = await waitWithin(page, budgetMs, startedAt, stopWhen);
  let retried = false;
  if (signal === null && !stopWhen()) {
    retried = true;
    signal = await waitWithin(page, budgetMs + retryBudgetMs, startedAt, stopWhen);
  }
  await disarmSettle(page);
  return { signal, elapsedMs: Date.now() - startedAt, budgetMs: retried ? budgetMs + retryBudgetMs : budgetMs, retried };
}
