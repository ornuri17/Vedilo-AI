// The gesture, drag and device-motion listeners of the view (2.5.4, and candidates for 2.5.1 and
// 2.5.7; decision #190, wave 2 card 8; decision #198). Reads only:
// - the window's own listeners, one DOMDebugger.getEventListeners call: the device motion and
//   orientation counts, and the gesture events it listens for;
// - the device motion and orientation listeners of every frame's window (frameMotionListeners);
// - every node's gesture listeners, one getEventListeners call on the document with depth -1 and
//   pierce (so open and closed shadow roots, and same-process frames, which are counted, not read);
// - the elements with draggable="true" in the top document and its open shadow roots, one evaluate.
//   It lists MAX_DRAGGABLE of them and counts all; past that, the nodes with listeners are asked
//   whether they are draggable, so a draggable node is either kept or counted.
// Each node is keyed by the tree. A node the tree leaves out (a plain div) is kept with `near`: its
// first child in the tree, else its nearest ancestor in the tree, from one getPartialAXTree call.
// At most MAX_LISTENER_NODES nodes are kept, in tree order; the rest are counted. Only event types,
// keys and roles leave the page, never a handler's source or the page's text.

import type { CDPSession, Page } from "playwright";
import { GESTURE_EVENT_TYPES, MOTION_EVENT_TYPES, type FrameMotionListeners, type GestureEventType, type ListenerNode, type ListenersFacts, type MotionListenerCounts } from "@vedilo/shared";
import { cdpSession, release } from "./cdp.ts";
import type { CapturedTree } from "./snapshot.ts";

/** At most this many nodes with listeners (or draggable) are kept; the rest are counted in `nodesNotRead`. */
export const MAX_LISTENER_NODES = 500;
/** At most this many draggable elements are listed in the page. */
const MAX_DRAGGABLE = 2 * MAX_LISTENER_NODES;

const GESTURE_TYPES: ReadonlySet<string> = new Set(GESTURE_EVENT_TYPES);
const typeOrder = (type: GestureEventType) => GESTURE_EVENT_TYPES.indexOf(type);

interface CdpListener {
  type: string;
  backendNodeId?: number;
}

/** The gesture types among `listeners`, in GESTURE_EVENT_TYPES order, each once. */
function gestureTypes(listeners: CdpListener[]): GestureEventType[] {
  const types = new Set(listeners.map((listener) => listener.type).filter((type): type is GestureEventType => GESTURE_TYPES.has(type)));
  return [...types].sort((a, b) => typeOrder(a) - typeOrder(b));
}

/** The window's listeners for each device motion and orientation event. */
export function motionCounts(listeners: CdpListener[]): MotionListenerCounts {
  const counts = Object.fromEntries(MOTION_EVENT_TYPES.map((type) => [type, 0])) as MotionListenerCounts;
  for (const listener of listeners) if (listener.type in counts) counts[listener.type as keyof MotionListenerCounts] += 1;
  return counts;
}

async function objectFor(cdp: CDPSession, expression: string, group: string, contextId?: number): Promise<string | undefined> {
  const { result } = await cdp.send("Runtime.evaluate", { expression, objectGroup: group, returnByValue: false, ...(contextId === undefined ? {} : { contextId }) });
  return result.objectId;
}

/**
 * The window's own listeners: the top window's, or with `contextId` the window of that context's
 * frame. `window` can't be replaced by page script. It must be the frame's default context: an
 * isolated world's window shows none of the page's listeners.
 */
export async function windowListeners(cdp: CDPSession, group: string, contextId?: number): Promise<CdpListener[]> {
  const objectId = await objectFor(cdp, "window", group, contextId);
  if (!objectId) throw new Error("listener facts: the window couldn't be read");
  return (await cdp.send("DOMDebugger.getEventListeners", { objectId, depth: 0 })).listeners;
}

interface FrameTreeNode {
  frame: { id: string };
  childFrames?: FrameTreeNode[];
}
const frameIds = (tree: FrameTreeNode): string[] => [tree.frame.id, ...(tree.childFrames ?? []).flatMap(frameIds)];

/**
 * The device motion and orientation listeners of the windows of `page`'s frames, at every depth.
 * The page's session holds its same-process frames, and each out-of-process frame has a session of
 * its own (Playwright refuses one for a same-process frame). Each is a new session, opened for this
 * read and closed after it: it enables Runtime to learn each frame's default context, and reads only.
 * A frame whose window can't be read is in `frames` and not in `read`.
 */
export async function frameMotionListeners(page: Page): Promise<FrameMotionListeners> {
  const main = page.mainFrame();
  const children = page.frames().filter((frame) => frame !== main);
  const motion = motionCounts([]);
  if (children.length === 0) return { frames: 0, read: 0, motion };
  const read = new Set<string>();
  let mainId: string | undefined;
  for (const frame of [main, ...children]) {
    const cdp = await page.context().newCDPSession(frame).catch(() => undefined);
    if (!cdp) continue;
    try {
      const contexts = new Map<string, number>();
      cdp.on("Runtime.executionContextCreated", ({ context }) => {
        const aux = context.auxData as { frameId?: string; isDefault?: boolean } | undefined;
        if (aux?.isDefault && aux.frameId) contexts.set(aux.frameId, context.id);
      });
      await cdp.send("Runtime.enable"); // reports every existing context before it returns
      const { frameTree } = await cdp.send("Page.getFrameTree");
      if (frame === main) mainId = frameTree.frame.id;
      for (const frameId of frameIds(frameTree)) {
        const contextId = contexts.get(frameId);
        if (frameId === mainId || read.has(frameId) || contextId === undefined) continue;
        const listeners = await windowListeners(cdp, "vedilo-frame-motion", contextId).catch(() => undefined);
        if (!listeners) continue;
        read.add(frameId);
        const counts = motionCounts(listeners);
        for (const type of MOTION_EVENT_TYPES) motion[type] += counts[type];
      }
    } finally {
      await cdp.detach().catch(() => undefined);
    }
  }
  // A frame that came between the two lists is read and counted; one that went is counted, unread.
  return { frames: Math.max(children.length, read.size), read: read.size, motion };
}

/**
 * Runs in the page: the document, its body, and up to `max` elements with draggable="true" in the top
 * document and its open shadow roots, in tree order, and how many there are in all. Reads attributes only.
 */
function draggableInPage(max: number): { total: number; nodes: unknown[] } {
  const out: Element[] = [];
  let total = 0;
  const visit = (root: Document | ShadowRoot) => {
    for (const element of Array.from(root.querySelectorAll("*"))) {
      if ((element.getAttribute("draggable") ?? "").trim().toLowerCase() === "true" && ++total <= max) out.push(element);
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  return { total, nodes: [document, document.body, ...out] };
}

/** Runs in the page on one node: whether draggableInPage counts it (draggable="true", in the top document or its open shadow roots). */
function countedDraggableInPage(this: Node): boolean {
  if (this.nodeType !== 1 || ((this as Element).getAttribute("draggable") ?? "").trim().toLowerCase() !== "true") return false;
  let root = this.getRootNode();
  while (root.nodeType === 11) {
    if ((root as ShadowRoot).mode !== "open") return false;
    root = (root as ShadowRoot).host.getRootNode();
  }
  const view = (root as Document).defaultView;
  return view !== null && view === view.top;
}

/** Runs in the page on one node: whether it is in the top document, not in a frame's. Works from any frame's realm. */
function inTopDocumentInPage(this: Node): boolean {
  const view = (this.ownerDocument ?? (this as Document)).defaultView;
  return view !== null && view === view.top;
}

/** The in-page functions as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const inPageSource = (fn: (...args: never[]) => unknown) => `function (...args) { const __name = (target) => target; return (${fn.toString()}).apply(this, args); }`;
const DRAGGABLE_SOURCE = inPageSource(draggableInPage);
const IN_TOP_SOURCE = inPageSource(inTopDocumentInPage);
const COUNTED_DRAGGABLE_SOURCE = inPageSource(countedDraggableInPage);

/** The backend ids of the document, the body and the listed draggable elements, and how many draggable elements there are. */
async function draggableIds(cdp: CDPSession, group: string): Promise<{ document?: number; body?: number; draggable: number[]; total: number }> {
  const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression: `(${DRAGGABLE_SOURCE})(${MAX_DRAGGABLE})`, objectGroup: group, returnByValue: false });
  if (exceptionDetails || !result.objectId) throw new Error(`listener facts failed in the page: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? "no result"}`);
  const { result: fields } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
  const total = fields.find((field) => field.name === "total")?.value?.value;
  const nodesId = fields.find((field) => field.name === "nodes")?.value?.objectId;
  if (typeof total !== "number" || !nodesId) throw new Error("listener facts: the draggable elements couldn't be read");
  const { result: items } = await cdp.send("Runtime.getProperties", { objectId: nodesId, ownProperties: true });
  const ids = new Map<number, number>();
  await Promise.all(
    items.map(async (item) => {
      if (!/^\d+$/.test(item.name) || !item.value?.objectId) return;
      const described = await cdp.send("DOM.describeNode", { objectId: item.value.objectId }).catch(() => null);
      if (described) ids.set(Number(item.name), described.node.backendNodeId);
    }),
  );
  const draggable = [...ids].filter(([index]) => index >= 2).sort((a, b) => a[0] - b[0]).map(([, id]) => id);
  return { document: ids.get(0), body: ids.get(1), draggable, total };
}

/** Which of `backendIds` the in-page function `source` says yes to, asked of each node in its own realm. A node that went away is a no. */
async function nodesWhere(cdp: CDPSession, backendIds: number[], source: string, group: string): Promise<Set<number>> {
  const flags = await Promise.all(
    backendIds.map(async (backendNodeId) => {
      const { object } = await cdp.send("DOM.resolveNode", { backendNodeId, objectGroup: group }).catch(() => ({ object: { objectId: undefined } }));
      if (!object.objectId) return false;
      const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: source, objectId: object.objectId, returnByValue: true }).catch(() => ({ result: { value: false } }));
      return result.value === true;
    }),
  );
  return new Set(backendIds.filter((_, index) => flags[index]));
}

interface AXRelative {
  nodeId: string;
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

/** The tree node nearest a node the tree leaves out: its first child in the tree, else its nearest ancestor in it. */
async function nearKey(cdp: CDPSession, backendNodeId: number, tree: CapturedTree): Promise<string | undefined> {
  const result = await cdp.send("Accessibility.getPartialAXTree", { backendNodeId, fetchRelatives: true }).catch(() => null);
  if (!result) return undefined;
  const nodes = result.nodes as AXRelative[];
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const keyOf = (node: AXRelative | undefined) => (node?.backendDOMNodeId === undefined ? undefined : tree.keyForBackendId.get(node.backendDOMNodeId));
  const self = nodes.find((node) => node.backendDOMNodeId === backendNodeId);
  if (!self) return undefined;
  for (const childId of self.childIds ?? []) {
    const key = keyOf(byId.get(childId));
    if (key !== undefined) return key;
  }
  for (let current = self.parentId ? byId.get(self.parentId) : undefined; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
    const key = keyOf(current);
    if (key !== undefined) return key;
  }
  return undefined;
}

/** Reads the view's gesture, drag and device-motion listeners, keyed by `tree`. */
export async function readListeners(page: Page, tree: CapturedTree): Promise<ListenersFacts | undefined> {
  const cdp = await cdpSession(page);
  const group = `vedilo-listeners-${Math.random().toString(36).slice(2)}`;
  try {
    const onWindow = await windowListeners(cdp, group);
    const documentId = await objectFor(cdp, "document", group);
    if (!documentId) throw new Error("listener facts: the document couldn't be read");
    const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: documentId, depth: -1, pierce: true });
    const ids = await draggableIds(cdp, group);

    // Each node's gesture types and whether it is draggable.
    const byNode = new Map<number, { types: CdpListener[]; draggable: boolean }>();
    const entryFor = (id: number) => byNode.get(id) ?? byNode.set(id, { types: [], draggable: false }).get(id)!;
    for (const listener of listeners as CdpListener[]) {
      if (listener.backendNodeId !== undefined && GESTURE_TYPES.has(listener.type)) entryFor(listener.backendNodeId).types.push(listener);
    }
    for (const id of ids.draggable) entryFor(id).draggable = true;

    // Past MAX_DRAGGABLE the page only counted. A node with listeners is asked whether it is one of
    // them; the others aren't kept, and are counted. With MAX_DRAGGABLE draggable nodes before them
    // in the page, they are past the first MAX_LISTENER_NODES in tree order anyway.
    let draggableNotListed = 0;
    const pastCap = ids.total - Math.min(ids.total, MAX_DRAGGABLE);
    if (pastCap > 0) {
      const listed = new Set(ids.draggable);
      const draggableWithListeners = await nodesWhere(cdp, [...byNode.keys()].filter((id) => !listed.has(id)), COUNTED_DRAGGABLE_SOURCE, group);
      for (const id of draggableWithListeners) byNode.get(id)!.draggable = true;
      draggableNotListed = pastCap - draggableWithListeners.size;
    }

    // A keyed node is in the top document. Of the others, a node in a frame's document isn't read (as
    // for the rest of the view facts) and is counted; the rest are placed by their nearest tree node.
    const treeIndex = new Map(tree.snapshot.order.map((key, index) => [key, index]));
    const kept: { node: ListenerNode; order: number; id: number }[] = [];
    const unkeyed: number[] = [];
    for (const [id, entry] of byNode) {
      const key = tree.keyForBackendId.get(id);
      if (id === ids.document) kept.push({ node: { target: "document", types: gestureTypes(entry.types), draggable: false }, order: -2, id });
      else if (key !== undefined) kept.push({ node: { target: id === ids.body ? "body" : "element", key, role: tree.snapshot.nodes[key]!.role, types: gestureTypes(entry.types), draggable: entry.draggable }, order: treeIndex.get(key)!, id });
      else if (id === ids.body) kept.push({ node: { target: "body", types: gestureTypes(entry.types), draggable: entry.draggable }, order: -1, id });
      else unkeyed.push(id);
    }
    const looked = unkeyed.sort((a, b) => a - b).slice(0, MAX_LISTENER_NODES);
    const top = await nodesWhere(cdp, looked, IN_TOP_SOURCE, group);
    const inFrames = looked.filter((id) => !top.has(id)).length;
    const placed = await Promise.all(
      looked.filter((id) => top.has(id)).map(async (id) => {
        const near = await nearKey(cdp, id, tree);
        const entry = byNode.get(id)!;
        const node: ListenerNode = { target: "element", ...(near === undefined ? {} : { near }), types: gestureTypes(entry.types), draggable: entry.draggable };
        // Just after its nearest tree node; with none, last.
        return { node, order: near === undefined ? Number.MAX_SAFE_INTEGER : treeIndex.get(near)! + 0.5, id };
      }),
    );
    const all = [...kept, ...placed].sort((a, b) => a.order - b.order || a.id - b.id);
    const nodes = all.slice(0, MAX_LISTENER_NODES).map((entry) => entry.node);
    return {
      motion: motionCounts(onWindow),
      frameMotion: await frameMotionListeners(page),
      windowTypes: gestureTypes(onWindow),
      nodes,
      nodesNotRead: byNode.size + draggableNotListed - inFrames - nodes.length,
      nodesInFrames: inFrames,
    };
  } finally {
    await release(cdp, group);
  }
}
