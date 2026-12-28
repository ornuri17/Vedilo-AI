// Focus establishment by keyboard (architecture brief, "Step loop", step 3): reaching a target by
// keyboard is itself under test, so focus is moved with Tab and confirmed, never set by script.

import type { Page } from "playwright";
import { cdpSession } from "./cdp.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

/** The backend DOM node id of the focused element, or null when focus is on the document itself. */
export async function focusedBackendId(page: Page): Promise<number | null> {
  const cdp = await cdpSession(page);
  const { result } = await cdp.send("Runtime.evaluate", {
    expression: "document.activeElement && document.activeElement !== document.body ? document.activeElement : null",
    objectGroup: "ally-focus",
  });
  try {
    if (!result.objectId) return null;
    const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
    return node.backendNodeId;
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "ally-focus" }).catch(() => undefined);
  }
}

/**
 * The focused node's key in `tree`, the tree's root key when focus is on the document, or null
 * when the focused element isn't in `tree` (the DOM changed since it was captured).
 */
export async function focusedKey(page: Page, tree: CapturedTree): Promise<string | null> {
  const backendId = await focusedBackendId(page);
  if (backendId === null) return tree.snapshot.rootKey;
  return tree.keyForBackendId.get(backendId) ?? null;
}

export interface FocusAttempt {
  reached: boolean;
  presses: number;
  /** The tree the focus was matched against, refreshed if the DOM changed on the way. */
  tree: CapturedTree;
}

/** Presses Tab until `targetKey` has focus, up to `maxPresses`. */
export async function focusByKeyboard(page: Page, targetKey: string, tree?: CapturedTree, maxPresses?: number): Promise<FocusAttempt> {
  let current = tree ?? (await captureTree(page));
  const limit = maxPresses ?? Object.values(current.snapshot.nodes).filter((node) => node.states.focusable).length + 5;
  if ((await focusedKey(page, current)) === targetKey) return { reached: true, presses: 0, tree: current };
  for (let presses = 1; presses <= limit; presses++) {
    await page.keyboard.press("Tab");
    let key = await focusedKey(page, current);
    if (key === null) {
      current = await captureTree(page);
      key = await focusedKey(page, current);
    }
    if (key === targetKey) return { reached: true, presses, tree: current };
  }
  return { reached: false, presses: limit, tree: current };
}

/**
 * Presses Tab until focus is back on the element with `backendId`, or on the document when it is
 * null, up to `maxPresses`. Stops once Tab has gone all the way round. An element Tab never reaches
 * (tabindex -1, removed or hidden since) can't be returned to, and `returned` is then false.
 */
export async function returnFocus(page: Page, backendId: number | null, maxPresses: number): Promise<{ returned: boolean; presses: number }> {
  if ((await focusedBackendId(page)) === backendId) return { returned: true, presses: 0 };
  let first: number | null | undefined;
  for (let presses = 1; presses <= maxPresses; presses++) {
    await page.keyboard.press("Tab");
    const now = await focusedBackendId(page);
    if (now === backendId) return { returned: true, presses };
    if (first === undefined) first = now;
    else if (now === first) return { returned: false, presses };
  }
  return { returned: false, presses: maxPresses };
}
