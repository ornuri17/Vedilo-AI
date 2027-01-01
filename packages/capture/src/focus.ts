// Focus establishment by keyboard (architecture brief, "Step loop", step 3): reaching a target by
// keyboard is itself under test, so focus is moved with Tab and confirmed, never set by script.

import type { CDPSession, Page } from "playwright";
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
    objectGroup: "vedilo-focus",
  });
  try {
    if (!result.objectId) return null;
    const { node } = await cdp.send("DOM.describeNode", { objectId: result.objectId });
    return node.backendNodeId;
  } finally {
    await cdp.send("Runtime.releaseObjectGroup", { objectGroup: "vedilo-focus" }).catch(() => undefined);
  }
}

/**
 * Extra reads, 50 ms apart, of a document that says it has focus itself while focus may still be
 * on its way into, or inside, an out-of-process frame.
 */
const OUT_OF_PROCESS_FOCUS_RETRIES = 4;

/**
 * Reads `read` again while it says the document itself has focus and `mayLag` is true. Chromium
 * hands focus to an out-of-process frame a moment after the page moved it there, so for that
 * moment both the frame's own document and the documents around it may say they hold focus.
 */
async function readSettled<T>(read: () => Promise<T | null>, mayLag: boolean): Promise<T | null> {
  let value = await read();
  for (let retry = 0; value === null && mayLag && retry < OUT_OF_PROCESS_FOCUS_RETRIES; retry++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    value = await read();
  }
  return value;
}

/**
 * Whether any of `frames`, read inside a document reached through `session`, or any frame inside
 * them, runs in another process than the document around it.
 */
function holdsOutOfProcessFrame(frames: FrameRead[], session: CDPSession): boolean {
  return frames.some((frame) => frame.session !== session || holdsOutOfProcessFrame(frame.frames, frame.session));
}

const ACTIVE_IN_DOCUMENT = "function () { const active = this.activeElement; return active && active !== this.body ? active : null; }";

/** The backend id of the element focused in a frame's document, or null when focus is on that document itself. */
async function focusedInFrame(frame: FrameRead): Promise<number | null> {
  const { session } = frame;
  const group = `vedilo-focus-${Math.random().toString(36).slice(2)}`;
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
 * inside a frame that was read, it is the node inside the frame (decision 0051), or the frame's
 * document key when focus is on that document itself.
 */
export async function focusedKey(page: Page, tree: CapturedTree): Promise<string | null> {
  let frames = tree.frames ?? [];
  const pageSession = await cdpSession(page);
  // Look again, briefly, before saying focus is on a document that holds an out-of-process frame
  // at any depth, or on the document of such a frame: either may not know yet where focus went.
  let backendId = await readSettled(() => focusedBackendId(page), holdsOutOfProcessFrame(frames, pageSession));
  if (backendId === null) return tree.snapshot.rootKey;
  let keys = tree.keyForBackendId;
  let session = pageSession;
  for (;;) {
    const frame = frames.find((candidate) => candidate.ownerBackendId === backendId);
    if (!frame) return keys.get(backendId) ?? null;
    const mayLag = frame.session !== session || holdsOutOfProcessFrame(frame.frames, frame.session);
    const inner = await readSettled(() => focusedInFrame(frame), mayLag).catch(() => undefined);
    if (inner === undefined) return null; // the frame's document went away since the capture
    if (inner === null) return frame.rootKey;
    backendId = inner;
    keys = frame.keyForBackendId;
    frames = frame.frames;
    session = frame.session;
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
 * null, up to `maxPresses`. Stops once Tab has gone all the way round: it left the element of its
 * first stop and came back to it. The stops of a native media player's controls all read as its media
 * element, so Tab moving from one to the next is not a round (#289). An element Tab never reaches
 * (tabindex -1, removed or hidden since) can't be returned to, and `returned` is then false.
 * `pressTab` makes each press; the tab walk passes one that presses again when the page never got the key.
 */
export async function returnFocus(
  page: Page,
  backendId: number | null,
  maxPresses: number,
  pressTab: () => Promise<unknown> = () => page.keyboard.press("Tab"),
): Promise<{ returned: boolean; presses: number }> {
  if ((await focusedBackendId(page)) === backendId) return { returned: true, presses: 0 };
  let first: number | null | undefined;
  let leftFirst = false;
  for (let presses = 1; presses <= maxPresses; presses++) {
    await pressTab();
    const now = await focusedBackendId(page);
    if (now === backendId) return { returned: true, presses };
    if (first === undefined) first = now;
    else if (now !== first) leftFirst = true;
    else if (leftFirst) return { returned: false, presses };
  }
  return { returned: false, presses: maxPresses };
}
