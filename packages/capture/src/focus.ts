// Focus establishment by keyboard (architecture brief, "Step loop", step 3): reaching a target by
// keyboard is itself under test, so focus is moved with Tab and confirmed, never set by script.

import type { Page } from "playwright";
import { cdpSession } from "./cdp.ts";
import { captureTree, type CapturedTree, type FrameRead } from "./snapshot.ts";

/**
 * The backend DOM node id of the focused element, or null when focus is on the document itself.
 * When focus is inside a frame this is the frame's element; `focusedKey` finds the node inside it.
 */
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

/** Extra reads, 50 ms apart, of an out-of-process frame that says its document itself has focus. */
const OUT_OF_PROCESS_FOCUS_RETRIES = 4;

const ACTIVE_IN_DOCUMENT = "function () { const active = this.activeElement; return active && active !== this.body ? active : null; }";

/** The backend id of the element focused in a frame's document, or null when focus is on that document itself. */
async function focusedInFrame(frame: FrameRead): Promise<number | null> {
  const { session } = frame;
  const group = `ally-focus-${Math.random().toString(36).slice(2)}`;
  try {
    const { object } = await session.send("DOM.resolveNode", { backendNodeId: frame.documentBackendId, objectGroup: group });
    const { result } = await session.send("Runtime.callFunctionOn", { functionDeclaration: ACTIVE_IN_DOCUMENT, objectId: object.objectId!, objectGroup: group });
    if (!result.objectId) return null;
    const { node } = await session.send("DOM.describeNode", { objectId: result.objectId });
    return node.backendNodeId;
  } finally {
    await session.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => undefined);
  }
}

/**
 * The focused node's key in `tree`, the tree's root key when focus is on the document, or null
 * when the focused element isn't in `tree` (the DOM changed since it was captured). When focus is
 * inside a frame that was read, it is the node inside the frame (decision 0044), or the frame's
 * document key when focus is on that document itself.
 */
export async function focusedKey(page: Page, tree: CapturedTree): Promise<string | null> {
  let backendId = await focusedBackendId(page);
  if (backendId === null) return tree.snapshot.rootKey;
  let keys = tree.keyForBackendId;
  let frames = tree.frames ?? [];
  const pageSession = await cdpSession(page);
  for (;;) {
    const frame = frames.find((candidate) => candidate.ownerBackendId === backendId);
    if (!frame) return keys.get(backendId) ?? null;
    let inner = await focusedInFrame(frame).catch(() => undefined);
    // Chromium hands focus to an out-of-process frame a moment after the page itself moved it
    // there, so the frame's own document may not have its focused element yet. Look again,
    // briefly, before saying focus is on that document.
    for (let retry = 0; inner === null && frame.session !== pageSession && retry < OUT_OF_PROCESS_FOCUS_RETRIES; retry++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      inner = await focusedInFrame(frame).catch(() => undefined);
    }
    if (inner === undefined) return null; // the frame's document went away since the capture
    if (inner === null) return frame.rootKey;
    backendId = inner;
    keys = frame.keyForBackendId;
    frames = frame.frames;
  }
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
