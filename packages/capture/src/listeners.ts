// The gesture, drag and device-motion listeners of the view (2.5.4, and candidates for 2.5.1 and
// 2.5.7; decision #190, wave 2 card 8; decision #198). Reads only:
// - the window's own listeners, one DOMDebugger.getEventListeners call: the device motion and
//   orientation counts, and the gesture events it listens for;
// - every node's gesture listeners, one getEventListeners call on the document with depth -1 and
//   pierce (so open and closed shadow roots, and same-process frames, which are counted, not read);
// - the elements with draggable="true" in the top document and its open shadow roots, one evaluate.
// Each node is keyed by the tree. A node the tree leaves out (a plain div) is kept with `near`: its
// first child in the tree, else its nearest ancestor in the tree, from one getPartialAXTree call.
// At most MAX_LISTENER_NODES nodes are kept, in tree order; the rest are counted. Only event types,
// keys and roles leave the page, never a handler's source or the page's text.

import type { CDPSession, Page } from "playwright";
import { GESTURE_EVENT_TYPES, MOTION_EVENT_TYPES, type GestureEventType, type ListenerNode, type ListenersFacts, type MotionListenerCounts } from "@ally-ai/shared";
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

async function objectFor(cdp: CDPSession, expression: string, group: string): Promise<string | undefined> {
  const { result } = await cdp.send("Runtime.evaluate", { expression, objectGroup: group, returnByValue: false });
  return result.objectId;
}

/** The window's own listeners. */
export async function windowListeners(cdp: CDPSession, group: string): Promise<CdpListener[]> {
  const objectId = await objectFor(cdp, "window", group);
  if (!objectId) throw new Error("listener facts: the window couldn't be read");
  return (await cdp.send("DOMDebugger.getEventListeners", { objectId, depth: 0 })).listeners;
}

/**
 * Runs in the page: the document, its body, and up to `max` elements with draggable="true" in the top
 * document and its open shadow roots, in tree order. Reads attributes only.
 */
function draggableInPage(max: number): unknown[] {
  const out: Element[] = [];
  const visit = (root: Document | ShadowRoot) => {
    for (const element of Array.from(root.querySelectorAll("*"))) {
      if (out.length < max && (element.getAttribute("draggable") ?? "").trim().toLowerCase() === "true") out.push(element);
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  return [document, document.body, ...out];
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

/** The backend ids of the document, the body and the draggable elements. */
async function draggableIds(cdp: CDPSession, group: string): Promise<{ document?: number; body?: number; draggable: number[] }> {
  const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression: `(${DRAGGABLE_SOURCE})(${MAX_DRAGGABLE})`, objectGroup: group, returnByValue: false });
  if (exceptionDetails || !result.objectId) throw new Error(`listener facts failed in the page: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? "no result"}`);
  const { result: items } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
  const ids = new Map<number, number>();
  await Promise.all(
    items.map(async (item) => {
      if (!/^\d+$/.test(item.name) || !item.value?.objectId) return;
      const described = await cdp.send("DOM.describeNode", { objectId: item.value.objectId }).catch(() => null);
      if (described) ids.set(Number(item.name), described.node.backendNodeId);
    }),
  );
  const draggable = [...ids].filter(([index]) => index >= 2).sort((a, b) => a[0] - b[0]).map(([, id]) => id);
  return { document: ids.get(0), body: ids.get(1), draggable };
}

/** Which of `backendIds` are in the top document, asked of each node in its own realm. A node that went away isn't. */
async function inTopDocument(cdp: CDPSession, backendIds: number[], group: string): Promise<Set<number>> {
  const flags = await Promise.all(
    backendIds.map(async (backendNodeId) => {
      const { object } = await cdp.send("DOM.resolveNode", { backendNodeId, objectGroup: group }).catch(() => ({ object: { objectId: undefined } }));
      if (!object.objectId) return false;
      const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: IN_TOP_SOURCE, objectId: object.objectId, returnByValue: true }).catch(() => ({ result: { value: false } }));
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
  const group = `ally-listeners-${Math.random().toString(36).slice(2)}`;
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
    const top = await inTopDocument(cdp, looked, group);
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
      windowTypes: gestureTypes(onWindow),
      nodes,
      nodesNotRead: byNode.size - inFrames - nodes.length,
      nodesInFrames: inFrames,
    };
  } finally {
    await release(cdp, group);
  }
}
