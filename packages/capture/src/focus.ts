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
