// A frozen copy of capture's snapshot.ts as it was before frames (decision 0051), kept only as the
// oracle for frames.browser.test.ts: the 29 fixtures, which have no frame, must give byte-identical
// snapshots through the new capture. Never edit it; delete it with that test.

// Reads Chromium's full accessibility tree over CDP and normalizes it into an A11ySnapshot:
// ignored nodes are dropped (their children move up), DOM facts and bounds are added in one
// batched page call, and every node gets a semantic key. Page.accessibility is deprecated, so
// this never uses it.

import type { CDPSession, Page } from "playwright";
import type { A11yNode, A11ySnapshot, Bounds, ClickSignal, NameSource, NodeStates, RelationTarget } from "@vedilo/shared";
import { callWithObjects, cdpSession, release, resolveNodes } from "../src/cdp.ts";
import { assignKeys, normalizeLabel } from "../src/keys.ts";

interface AXValue {
  type: string;
  value?: unknown;
  relatedNodes?: { backendDOMNodeId?: number; idref?: string; text?: string }[];
}

interface AXSource {
  type: string;
  value?: AXValue;
  attribute?: string;
  nativeSource?: string;
  superseded?: boolean;
}

interface AXNode {
  nodeId: string;
  ignored: boolean;
  role?: AXValue;
  name?: AXValue & { sources?: AXSource[] };
  description?: AXValue;
  value?: AXValue;
  properties?: { name: string; value: AXValue }[];
  parentId?: string;
  childIds?: string[];
  backendDOMNodeId?: number;
}

interface PageFacts {
  kind: "element" | "text";
  rect: [number, number, number, number] | null;
  text: string;
  tag?: string;
  attrs?: Record<string, string>;
  cursor?: string;
  position?: string;
  /** Click handlers a framework stores on the element and runs from a listener higher up. */
  delegated?: ClickSignal[];
  /** Set later, through CDP: a click or pointer listener registered on the element itself. */
  ownListener?: boolean;
}

/** The snapshot plus a map from backend DOM node ids to keys, valid while the page's DOM is unchanged. */
export interface CapturedTree {
  snapshot: A11ySnapshot;
  keyForBackendId: Map<number, string>;
  backendIdForKey: Map<string, number>;
}

const DROPPED_ROLES = new Set(["InlineTextBox"]);
const INTERACTIVE_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "slider", "spinbutton",
  "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "gridcell",
]);
const NATIVE_INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "summary", "option", "label"]);
const POINTER_EVENTS = new Set(["click", "mousedown", "mouseup", "pointerdown", "pointerup"]);
const TEXT_LIMIT = 500;

// Delegated click handling is read from where each framework stores an element's handlers; no page
// code is called. React (17+: __reactProps$..., 16: __reactEventHandlers$...) runs them from one
// listener on its root container; Solid runs $$click-style handlers from one document listener;
// Svelte 5 runs __click-style handlers (a function, or an array whose first item is the function)
// from one root listener.
// Frameworks that attach real listeners to the element (Vue, Preact, Svelte, Angular) are caught by
// the own-listener check instead.
const PAGE_FACTS = `function () {
  const out = [];
  const allowed = ["id", "type", "autocomplete", "tabindex", "href", "role", "inputmode"];
  const reactHandlers = ["onClick", "onClickCapture", "onMouseDown", "onMouseUp", "onPointerDown", "onPointerUp"];
  const solidHandlers = ["$$click", "$$mousedown", "$$mouseup", "$$pointerdown", "$$pointerup"];
  const svelteHandlers = ["__click", "__mousedown", "__mouseup", "__pointerdown", "__pointerup"];
  const isHandler = (value) => typeof value === "function" || (Array.isArray(value) && typeof value[0] === "function");
  const delegated = (node) => {
    const found = [];
    for (const key of Object.keys(node)) {
      if (!key.startsWith("__reactProps$") && !key.startsWith("__reactEventHandlers$")) continue;
      const props = node[key];
      if (props && reactHandlers.some((name) => typeof props[name] === "function")) { found.push("react-delegated"); break; }
    }
    if (solidHandlers.some((name) => typeof node[name] === "function")) found.push("solid-delegated");
    if (svelteHandlers.some((name) => isHandler(node[name]))) found.push("svelte-delegated");
    return found;
  };
  for (const node of arguments) {
    if (!node) { out.push(null); continue; }
    if (node.nodeType === Node.TEXT_NODE) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      out.push({ kind: "text", rect: r.width || r.height ? [r.left + scrollX, r.top + scrollY, r.width, r.height] : null, text: (node.textContent || "").slice(0, ${TEXT_LIMIT}) });
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) { out.push(null); continue; }
    const style = getComputedStyle(node);
    const r = node.getBoundingClientRect();
    const attrs = {};
    for (const name of allowed) {
      const value = node.getAttribute(name);
      if (value === null) continue;
      attrs[name] = name === "href" ? (value.startsWith("#") ? value : "[url]") : value;
    }
    out.push({
      kind: "element",
      tag: node.tagName.toLowerCase(),
      attrs,
      cursor: style.cursor,
      position: style.position,
      rect: r.width || r.height ? [r.left + scrollX, r.top + scrollY, r.width, r.height] : null,
      text: (node.textContent || "").slice(0, ${TEXT_LIMIT}),
      delegated: delegated(node),
    });
  }
  return out;
}`;

function property(node: AXNode, name: string): AXValue | undefined {
  return node.properties?.find((entry) => entry.name === name)?.value;
}

function nameSource(node: AXNode, name: string): NameSource {
  if (!name.trim()) return "none";
  const source = node.name?.sources?.find((entry) => entry.value !== undefined && !entry.superseded);
  if (!source) return "other";
  if (source.type === "relatedElement" && source.attribute === "aria-labelledby") return "labelledby";
  if (source.type === "attribute" && source.attribute === "aria-label") return "aria-label";
  if (source.type === "relatedElement" && source.nativeSource?.startsWith("label")) return "label";
  if (source.type === "contents") return "contents";
  if (source.type === "placeholder") return "placeholder";
  if (source.type === "attribute" && source.attribute === "title") return "title";
  return "other";
}

function states(node: AXNode): NodeStates {
  const out: NodeStates = {};
  const truthy = (name: string) => {
    const value = property(node, name)?.value;
    return value === true || value === "true";
  };
  if (truthy("focused")) out.focused = true;
  if (truthy("focusable")) out.focusable = true;
  if (truthy("disabled")) out.disabled = true;
  const invalid = property(node, "invalid")?.value;
  if (invalid !== undefined && invalid !== "false" && invalid !== false) out.invalid = true;
  if (truthy("required")) out.required = true;
  const checked = property(node, "checked")?.value;
  if (checked === "true" || checked === true) out.checked = true;
  else if (checked === "mixed") out.checked = "mixed";
  const expanded = property(node, "expanded")?.value;
  if (typeof expanded === "boolean") out.expanded = expanded;
  if (truthy("busy")) out.busy = true;
  if (truthy("modal")) out.modal = true;
  const editable = property(node, "editable")?.value;
  if (typeof editable === "string" && editable) out.editable = true;
  if (truthy("readonly")) out.readonly = true;
  return out;
}

function toBounds(rect: PageFacts["rect"]): Bounds | undefined {
  if (!rect) return undefined;
  const [x, y, width, height] = rect;
  return { x, y, width, height };
}

/** Builds the kept-node tree: ignored and dropped nodes vanish and their children move up. */
function normalize(axNodes: AXNode[]) {
  const byId = new Map(axNodes.map((node) => [node.nodeId, node]));
  const root = axNodes.find((node) => node.parentId === undefined) ?? axNodes[0];
  if (!root) throw new Error("the accessibility tree is empty");
  const kept: { ax: AXNode; parent?: string; children: string[] }[] = [];
  const keptIndex = new Map<string, number>();

  const visit = (node: AXNode, parentId: string | undefined) => {
    const drop = node !== root && (node.ignored || DROPPED_ROLES.has(String(node.role?.value)));
    let nextParent = parentId;
    if (!drop) {
      keptIndex.set(node.nodeId, kept.length);
      kept.push({ ax: node, parent: parentId, children: [] });
      if (parentId !== undefined) kept[keptIndex.get(parentId)!]!.children.push(node.nodeId);
      nextParent = node.nodeId;
    }
    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId);
      if (child) visit(child, nextParent);
    }
  };
  visit(root, undefined);
  return kept;
}

async function pageFacts(cdp: CDPSession, backendIds: number[]): Promise<(PageFacts | null)[]> {
  const group = `vedilo-capture-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, backendIds, group);
    const present = objectIds.flatMap((id, index) => (id ? [{ id, index }] : []));
    if (present.length === 0) return backendIds.map(() => null);
    const facts = await callWithObjects<(PageFacts | null)[]>(cdp, PAGE_FACTS, present.map((entry) => entry.id));
    const out: (PageFacts | null)[] = backendIds.map(() => null);
    present.forEach((entry, position) => (out[entry.index] = facts[position] ?? null));

    // Click listeners, only for elements that look clickable but aren't natively interactive.
    await Promise.all(
      present.map(async (entry) => {
        const fact = out[entry.index];
        if (!fact || fact.kind !== "element" || NATIVE_INTERACTIVE_TAGS.has(fact.tag ?? "")) return;
        if (fact.cursor !== "pointer" && fact.attrs?.tabindex === undefined) return;
        const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: entry.id, depth: 0 });
        fact.ownListener = listeners.some((listener: { type: string }) => POINTER_EVENTS.has(listener.type));
      }),
    );
    return out;
  } finally {
    await release(cdp, group);
  }
}

/** Captures the page's accessibility tree with semantic keys, plus a backend-id index for probes. */
export async function legacyCaptureTree(page: Page): Promise<CapturedTree> {
  const cdp = await cdpSession(page);
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: AXNode[] };
  const kept = normalize(nodes);
  const backendIds = kept.map((entry) => entry.ax.backendDOMNodeId ?? -1);
  const facts = await pageFacts(cdp, backendIds.filter((id) => id >= 0));
  const factFor = new Map<number, PageFacts | null>();
  backendIds.filter((id) => id >= 0).forEach((id, index) => factFor.set(id, facts[index] ?? null));

  const drafts = kept.map((entry) => {
    const ax = entry.ax;
    const role = String(ax.role?.value ?? "unknown");
    const name = typeof ax.name?.value === "string" ? ax.name.value : "";
    const fact = ax.backendDOMNodeId !== undefined ? factFor.get(ax.backendDOMNodeId) ?? null : null;
    const clickSignals: ClickSignal[] = [...(fact?.ownListener ? (["own-listener"] as const) : []), ...(fact?.delegated ?? [])];
    const nodeStates = states(ax);
    const interactive = INTERACTIVE_ROLES.has(role) || nodeStates.focusable === true || clickSignals.length > 0 || fact?.cursor === "pointer";
    const live = property(ax, "live")?.value;
    const draft: Omit<A11yNode, "key" | "treePath" | "parent" | "children" | "relations"> & { id: string } = {
      id: ax.nodeId,
      role,
      name,
      description: typeof ax.description?.value === "string" ? ax.description.value : "",
      nameSource: nameSource(ax, name),
      states: nodeStates,
    };
    if (!name.trim() && interactive && fact) draft.text = normalizeLabel(fact.text, false);
    if (typeof ax.value?.value === "string" && ax.value.value !== "") draft.value = ax.value.value;
    if (live === "polite" || live === "assertive") {
      draft.live = { politeness: live, atomic: property(ax, "atomic")?.value === true };
      const relevant = property(ax, "relevant")?.value;
      if (typeof relevant === "string") draft.live.relevant = relevant;
    }
    if (fact?.kind === "element") {
      draft.dom = {
        tag: fact.tag ?? "",
        attributes: fact.attrs ?? {},
        pointerCursor: fact.cursor === "pointer",
        clickSignals,
        fixedOrSticky: fact.position === "fixed" || fact.position === "sticky",
      };
    }
    const bounds = toBounds(fact?.rect ?? null);
    if (bounds) draft.bounds = bounds;
    const level = property(ax, "level")?.value;
    if (typeof level === "number") draft.level = level;
    return { draft, entry };
  });

  // Plain wrappers (unnamed, non-interactive, non-live generics) carry no meaning but churn keys and
  // diffs when a page re-renders, so they are pruned and their children move up. A generic that has
  // a pointer handler, focus or a live region stays (it may be a control in disguise), and so does a
  // fixed or sticky one (it may cover focused content).
  const isPlainWrapper = ({ draft }: (typeof drafts)[number]) =>
    draft.role === "generic" && !draft.name.trim() && !draft.states.focusable && !draft.live &&
    !draft.dom?.clickSignals.length && !draft.dom?.pointerCursor && !draft.dom?.fixedOrSticky;
  const pruned = new Set(drafts.filter(isPlainWrapper).map(({ draft }) => draft.id));
  const entryById = new Map(drafts.map(({ entry }) => [entry.ax.nodeId, entry]));
  const keptParent = (id: string | undefined): string | undefined => {
    let current = id;
    while (current !== undefined && pruned.has(current)) current = entryById.get(current)?.parent;
    return current;
  };
  const survivors = drafts.filter(({ draft }) => !pruned.has(draft.id));
  for (const { entry } of survivors) entry.parent = keptParent(entry.parent);
  for (const { entry } of survivors) entry.children = [];
  for (const { entry } of survivors) if (entry.parent !== undefined) entryById.get(entry.parent)!.children.push(entry.ax.nodeId);

  const { keyFor, treePathFor } = assignKeys(
    survivors.map(({ draft, entry }) => ({ id: draft.id, parent: entry.parent, role: draft.role, name: draft.name, text: draft.text })),
  );

  const keyForBackendId = new Map<number, string>();
  const backendIdForKey = new Map<string, number>();
  for (const { entry } of survivors) {
    const backendId = entry.ax.backendDOMNodeId;
    if (backendId === undefined) continue;
    const key = keyFor.get(entry.ax.nodeId)!;
    keyForBackendId.set(backendId, key);
    backendIdForKey.set(key, backendId);
  }

  const relation = (ax: AXNode, name: string): RelationTarget[] =>
    (property(ax, name)?.relatedNodes ?? []).map((related) => {
      const target: RelationTarget = {};
      const key = related.backendDOMNodeId !== undefined ? keyForBackendId.get(related.backendDOMNodeId) : undefined;
      if (key) target.key = key;
      const text = related.text ?? (related.backendDOMNodeId !== undefined ? factFor.get(related.backendDOMNodeId)?.text : undefined);
      if (text) target.text = normalizeLabel(text, false);
      return target;
    });

  const nodesByKey: Record<string, A11yNode> = {};
  const order: string[] = [];
  let rootKey = "";
  let focusedKey = "";
  for (const { draft, entry } of survivors) {
    const key = keyFor.get(draft.id)!;
    const { id: _id, ...rest } = draft;
    const node: A11yNode = {
      ...rest,
      key,
      relations: {
        labelledBy: relation(entry.ax, "labelledby"),
        describedBy: relation(entry.ax, "describedby"),
        errorMessage: relation(entry.ax, "errormessage"),
        controls: relation(entry.ax, "controls"),
      },
      children: entry.children.map((child) => keyFor.get(child)!),
      treePath: treePathFor.get(draft.id)!,
    };
    if (entry.parent !== undefined) node.parent = keyFor.get(entry.parent)!;
    else rootKey = key;
    if (node.states.focused) focusedKey = key;
    nodesByKey[key] = node;
    order.push(key);
  }

  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  const snapshot: A11ySnapshot = {
    url: page.url(),
    takenAt: new Date().toISOString(),
    viewport,
    scroll,
    focusedKey: focusedKey || rootKey,
    rootKey,
    nodes: nodesByKey,
    order,
  };
  return { snapshot, keyForBackendId, backendIdForKey };
}
