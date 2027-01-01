// Reads Chromium's full accessibility tree over CDP and normalizes it into an A11ySnapshot:
// ignored nodes are dropped (their children move up), DOM facts and bounds are added in one
// batched page call, and every node gets a semantic key. Page.accessibility is deprecated, so
// this never uses it. Frames are read into the tree under their element (decision 0051).

import type { CDPSession, Page } from "playwright";
import type { A11yNode, A11ySnapshot, Bounds, ClickSignal, FrameEntry, NameSource, NodeStates, RelationTarget } from "@vedilo/shared";
import { callOn, callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import { MAX_FRAME_DEPTH, MAX_FRAMES, cutFrameUrl, frameOrigin, knownFrames, originLabel } from "./frames.ts";
import { assignKeys, frameKey, framePath, normalizeLabel } from "./keys.ts";
import { nextFrames, PLAYER_SETTLE_CAP_MS, PLAYER_SETTLE_MIN_REREADS, playerControlSets, playerId, type PlayerRef, sameControlSets, settledControlSets } from "./players.ts";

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
  /** An audio or video element with `controls`: the browser draws a player for it (#298). Not kept in the snapshot. */
  player?: boolean;
}

/** A frame read into the tree: what focus needs to find the focused node inside it. */
export interface FrameRead {
  frameId: string;
  /** The session the frame's DOM is reached through: the page's own, or the frame's own when it runs in another process. */
  session: CDPSession;
  /** The backend id of the frame's element, in the session of the document that holds it. */
  ownerBackendId: number;
  /** The backend id of the frame's document, in `session`. */
  documentBackendId: number;
  /** The key of the frame's document node in the snapshot. */
  rootKey: string;
  /** The frame's nodes by backend id in `session`. */
  keyForBackendId: Map<number, string>;
  /** Frames read inside this one. */
  frames: FrameRead[];
}

/**
 * The snapshot plus a map from backend DOM node ids to keys, valid while the page's DOM is unchanged.
 * The two maps hold the top document's nodes only: a probe that measures a node by its backend id
 * measures in the top document's coordinates, so nodes inside frames stay out of them (decision 0051).
 */
export interface CapturedTree {
  snapshot: A11ySnapshot;
  keyForBackendId: Map<number, string>;
  backendIdForKey: Map<string, number>;
  /** The frames read into the snapshot, outermost first. Absent on a page with no frame. */
  frames?: FrameRead[];
}

const DROPPED_ROLES = new Set(["InlineTextBox"]);
/** Roles of controls: a node with one of them is interactive whatever its DOM says. */
export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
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
      player: (node.localName === "audio" || node.localName === "video") && node.hasAttribute("controls"),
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

/** A rect in the node's own document, moved by `offset` into the top document's coordinates. */
function toBounds(rect: PageFacts["rect"], offset?: { x: number; y: number }): Bounds | undefined {
  if (!rect) return undefined;
  const [x, y, width, height] = rect;
  return offset ? { x: x + offset.x, y: y + offset.y, width, height } : { x, y, width, height };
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

/** Where a frame's document sits in the snapshot: under its element's key and path, moved by an offset. */
interface Placement {
  ownerKey: string;
  ownerPath: string;
  /** The top-document position of the frame's document origin (its content box, less its own scroll). */
  offset: { x: number; y: number };
}

/** One document's nodes, keyed and in document order. */
interface DocumentTree {
  nodes: A11yNode[];
  rootKey: string;
  /** The backend id of the document node, when the tree has one. */
  documentBackendId?: number;
  keyForBackendId: Map<number, string>;
  backendIdForKey: Map<string, number>;
  /** The frame elements (iframe, frame) in the tree, in document order. */
  owners: { key: string; treePath: string; backendId: number }[];
  /** The native media players (audio or video with `controls`) in the tree, in document order. */
  players: PlayerRef[];
}

const FRAME_TAGS = new Set(["iframe", "frame"]);

/** Reads one document's accessibility tree through `cdp`. Without a placement it is the top document, keyed as always. */
async function readDocument(cdp: CDPSession, nodes: AXNode[], placement?: Placement): Promise<DocumentTree> {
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
    const bounds = toBounds(fact?.rect ?? null, placement?.offset);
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

  const assigned = assignKeys(
    survivors.map(({ draft, entry }) => ({ id: draft.id, parent: entry.parent, role: draft.role, name: draft.name, text: draft.text })),
  );
  const keyFor = new Map([...assigned.keyFor].map(([id, key]) => [id, placement ? frameKey(placement.ownerKey, key) : key]));
  const treePathFor = (id: string) => (placement ? framePath(placement.ownerPath, assigned.treePathFor.get(id)!) : assigned.treePathFor.get(id)!);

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

  const out: A11yNode[] = [];
  const owners: DocumentTree["owners"] = [];
  const players: PlayerRef[] = [];
  let rootKey = "";
  let documentBackendId: number | undefined;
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
      treePath: treePathFor(draft.id),
    };
    if (entry.parent !== undefined) node.parent = keyFor.get(entry.parent)!;
    else {
      rootKey = key;
      documentBackendId = entry.ax.backendDOMNodeId;
    }
    if (FRAME_TAGS.has(node.dom?.tag ?? "") && entry.ax.backendDOMNodeId !== undefined) owners.push({ key, treePath: node.treePath, backendId: entry.ax.backendDOMNodeId });
    if (entry.ax.backendDOMNodeId !== undefined && factFor.get(entry.ax.backendDOMNodeId)?.player) players.push({ key, backendId: entry.ax.backendDOMNodeId });
    out.push(node);
  }
  return { nodes: out, rootKey, ...(documentBackendId !== undefined ? { documentBackendId } : {}), keyForBackendId, backendIdForKey, owners, players };
}

// The content-box corner of a frame element in its own document, and a document's scroll.
const CONTENT_ORIGIN = `function () {
  const r = this.getBoundingClientRect();
  const s = getComputedStyle(this);
  return [r.left + scrollX + this.clientLeft + parseFloat(s.paddingLeft), r.top + scrollY + this.clientTop + parseFloat(s.paddingTop)];
}`;
const DOCUMENT_SCROLL = `function () { return [this.defaultView.scrollX, this.defaultView.scrollY]; }`;

interface FramesRead {
  entries: FrameEntry[];
  reads: FrameRead[];
  /** Each read frame's document, by the key of its element. */
  documents: Map<string, DocumentTree>;
}

/** Attribute pairs from DOM.describeNode as a record. */
function attributeRecord(flat: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; flat && i + 1 < flat.length; i += 2) out[flat[i]!] = flat[i + 1]!;
  return out;
}

/** Reads every frame under the top document, depth first, and lists each one, read or not. */
async function readFrames(page: Page, cdp: CDPSession, top: DocumentTree): Promise<FramesRead> {
  const known = await knownFrames(page, cdp);
  const topOrigin = frameOrigin(page.url(), undefined);
  const entries: FrameEntry[] = [];
  const documents = new Map<string, DocumentTree>();
  const visited = new Set<string>();
  const readIds = new Set<string>([known.mainId]);
  let count = 0;

  const visit = async (doc: DocumentTree, session: CDPSession, docUrl: string, offset: { x: number; y: number }, depth: number, docOrigin: string): Promise<FrameRead[]> => {
    const reads: FrameRead[] = [];
    for (const owner of doc.owners) {
      const described = await session.send("DOM.describeNode", { backendNodeId: owner.backendId }).catch(() => null);
      const attributes = attributeRecord(described?.node.attributes);
      const frameId = described?.node.frameId;
      const info = frameId ? known.frames.get(frameId) : undefined;
      if (frameId) visited.add(frameId);
      // The page the element asks for, when it asks for one by URL (srcdoc wins over src).
      const src = attributes.srcdoc === undefined && attributes.src?.trim() ? URL.parse(attributes.src.trim(), docUrl)?.href : undefined;
      const wantsPage = src !== undefined && !src.startsWith("about:blank");
      // Still on its first, empty document while the page it asks for loads (or never comes).
      const waiting = info !== undefined && (info.url === "" || info.url === "about:blank") && wantsPage;
      const url = info?.unreachableUrl ?? (waiting || !info ? src : info.url) ?? "";
      const entry: FrameEntry = { key: owner.key, url: cutFrameUrl(url), read: false };
      entries.push(entry);
      // A same-process frame element has its document in the page's DOM; an out-of-process one doesn't,
      // and is known only through a session of its own.
      if (!frameId) entry.reason = "not-loaded";
      else if (!info) entry.reason = described?.node.contentDocument ? "not-loaded" : "no-session";
      else if (info.unreachableUrl || info.url.startsWith("chrome-error:")) entry.reason = "load-failed";
      else if (waiting) entry.reason = "not-loaded";
      else if (depth > MAX_FRAME_DEPTH) entry.reason = "too-deep";
      else if (count >= MAX_FRAMES) entry.reason = "too-many";
      if (entry.reason || !info || !frameId) continue;

      try {
        const frameSession = info.session;
        const { nodes } = (await frameSession.send("Accessibility.getFullAXTree", { frameId })) as { nodes: AXNode[] };
        const corner = await callOn<[number, number]>(session, owner.backendId, CONTENT_ORIGIN);
        const documentNode = nodes.find((node) => node.parentId === undefined)?.backendDOMNodeId;
        const scroll = documentNode !== undefined ? await callOn<[number, number]>(frameSession, documentNode, DOCUMENT_SCROLL) : null;
        if (!corner || !scroll) throw new Error("the frame's position couldn't be read");
        const frameOffset = { x: offset.x + corner[0] - scroll[0], y: offset.y + corner[1] - scroll[1] };
        const frameDoc = await readDocument(frameSession, nodes, { ownerKey: owner.key, ownerPath: owner.treePath, offset: frameOffset });
        if (frameDoc.documentBackendId === undefined) throw new Error("the frame has no document node");
        count += 1;
        const origin = frameOrigin(info.url, docOrigin, attributes.sandbox);
        entry.read = true;
        entry.origin = originLabel(origin, topOrigin);
        readIds.add(frameId);
        documents.set(owner.key, frameDoc);
        const inner = await visit(frameDoc, frameSession, info.url, frameOffset, depth + 1, origin);
        reads.push({ frameId, session: frameSession, ownerBackendId: owner.backendId, documentBackendId: frameDoc.documentBackendId, rootKey: frameDoc.rootKey, keyForBackendId: frameDoc.keyForBackendId, frames: inner });
      } catch {
        // Nothing of a frame that failed part-way stays in the snapshot.
        entry.read = false;
        delete entry.origin;
        entry.reason = "read-failed";
        documents.delete(owner.key);
        readIds.delete(frameId);
      }
    }
    return reads;
  };

  const reads = await visit(top, cdp, page.url(), { x: 0, y: 0 }, 1, topOrigin);
  // A frame no element led to is hidden from the tree. One inside a frame that wasn't read is
  // covered by that frame's own entry.
  for (const [id, info] of known.frames) {
    if (visited.has(id) || (info.parentId !== undefined && !readIds.has(info.parentId))) continue;
    entries.push({ url: cutFrameUrl(info.unreachableUrl ?? info.url), read: false, reason: "hidden" });
  }
  return { entries, reads, documents };
}

/**
 * Captures the page's accessibility tree with semantic keys, plus a backend-id index for probes.
 * On a page with a native media player (audio or video with `controls`, in the top document or a
 * frame that is read), it reads again a few frames later until every player's control set is the
 * same twice, so no read holds a half-built player (#298). When the sets are still changing after
 * `PLAYER_SETTLE_CAP_MS` (and at least `PLAYER_SETTLE_MIN_REREADS` reads again), the snapshot's
 * `playersBuilding` names those players. A page with no player is read once, as before.
 */
export async function captureTree(page: Page): Promise<CapturedTree> {
  const cdp = await cdpSession(page);
  const started = Date.now();
  let { tree, players } = await readTree(page, cdp);
  if (players.length === 0) return tree;
  const known = settledControlSets(page);
  let sets = playerControlSets(tree.snapshot, players, INTERACTIVE_ROLES);
  if (sameControlSets(sets, known)) return tree;
  let changing: PlayerRef[] = players;
  for (let rereads = 0; rereads < PLAYER_SETTLE_MIN_REREADS || Date.now() - started < PLAYER_SETTLE_CAP_MS; rereads += 1) {
    await nextFrames(cdp);
    ({ tree, players } = await readTree(page, cdp));
    const again = playerControlSets(tree.snapshot, players, INTERACTIVE_ROLES);
    if (sameControlSets(again, sets)) {
      known.clear();
      for (const [id, set] of again) known.set(id, set);
      return tree;
    }
    changing = players.filter((player) => again.get(playerId(player)) !== sets.get(playerId(player)));
    sets = again;
  }
  tree.snapshot.playersBuilding = changing.map((player) => player.key);
  return tree;
}

/** One read of the page's tree, and the native media players in it. */
async function readTree(page: Page, cdp: CDPSession): Promise<{ tree: CapturedTree; players: PlayerRef[] }> {
  const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: AXNode[] };
  const top = await readDocument(cdp, nodes);
  // Only a page with a frame pays for reading frames, and only its snapshot gains `frames`.
  const frames = page.frames().length > 1 ? await readFrames(page, cdp, top) : undefined;

  const nodesByKey: Record<string, A11yNode> = {};
  const order: string[] = [];
  let focusedKey = "";
  const add = (doc: DocumentTree) => {
    for (const node of doc.nodes) {
      nodesByKey[node.key] = node;
      order.push(node.key);
      if (node.states.focused) focusedKey = node.key;
      const inner = frames?.documents.get(node.key);
      if (!inner) continue;
      node.children = [...node.children, inner.rootKey];
      inner.nodes.find((child) => child.key === inner.rootKey)!.parent = node.key;
      add(inner);
    }
  };
  add(top);

  const viewport = page.viewportSize() ?? { width: 0, height: 0 };
  const scroll = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
  const snapshot: A11ySnapshot = {
    url: page.url(),
    takenAt: new Date().toISOString(),
    viewport,
    scroll,
    focusedKey: focusedKey || top.rootKey,
    rootKey: top.rootKey,
    nodes: nodesByKey,
    order,
    ...(frames && frames.entries.length > 0 ? { frames: frames.entries } : {}),
  };
  const tree: CapturedTree = { snapshot, keyForBackendId: top.keyForBackendId, backendIdForKey: top.backendIdForKey };
  if (frames && frames.reads.length > 0) tree.frames = frames.reads;
  const players = [...top.players, ...[...(frames?.documents.values() ?? [])].flatMap((doc) => doc.players)];
  return { tree, players };
}
