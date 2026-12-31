// The reflow and orientation probes (decision #143; 1.4.10 Reflow and 1.3.4 Orientation). Each puts
// the page in another run state with `applyState` (states.ts), measures that it got there with
// `stateReached`, compares the page there with the page in the run's own layout, and puts it back.
// It sends no input: the only change is the window size, and the page is checked to be back at its
// size afterwards. A page that isn't back throws, and the executor records `environment_error`.
//
// - Reflow, at small-320: the content past an edge (the page's, or a box's of its own that scrolls
//   sideways), outside the regions that may scroll in two dimensions; and the content shown in the
//   run's layout and gone at 320 (from the tree, or parked outside the view, as a closed drawer is),
//   with the new controls that might reveal it.
// - Orientation, in portrait (or in a desktop landscape when the run is in portrait): the content
//   gone in the other orientation, the new controls, and a quarter turn the page gives itself.
//
// Reading the layout is one read-only call in the page, as the colour facts are (colors.ts).

import type { Page } from "playwright";
import { RUN_STATES, type A11yNode, type A11ySnapshot, type LayoutItem, type LayoutOverflow, type ProbeResult, type RunState } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubText } from "./scrub.ts";
import { captureTree, INTERACTIVE_ROLES, type CapturedTree } from "./snapshot.ts";
import { applyState, evaluateIsolated, stateReached, type AppliedState } from "./states.ts";
import { visible } from "./tree.ts";

export type ReflowProbe = Extract<ProbeResult, { kind: "reflow" }>;
export type OrientationProbe = Extract<ProbeResult, { kind: "orientation" }>;

export interface LayoutOptions {
  /** How long to let the page answer a new size (resize listeners, media query listeners) before reading it. */
  waitMs?: number;
  /** Puts the page in a state; `applyState` unless a test replaces it. */
  apply?: (page: Page, state: RunState) => Promise<AppliedState>;
}

export const LAYOUT_DEFAULTS = { waitMs: 300 } as const;
/** The most items a list in a layout probe result holds. */
export const MAX_LAYOUT_ITEMS = 50;
const MAX_NAME = 80;

/** Tags whose content may need two dimensions to be used or understood (1.4.10's exception). */
const TWO_DIMENSIONAL_TAGS = ["table", "img", "svg", "canvas", "video", "audio", "iframe", "object", "embed", "map", "picture", "math"];
/** Roles that say the same: data tables and grids, images, toolbars and applications. */
const TWO_DIMENSIONAL_ROLES = ["table", "grid", "treegrid", "toolbar", "application", "img", "image", "math"];

interface InPageOptions {
  /** Indexes, into the node arguments, of the content to measure. */
  items: number[];
  tags: string[];
  roles: string[];
}

interface InPageItem {
  index: number;
  where: "page" | "clipped" | "fixed" | "region";
  /** Index of the nearest node argument at or around the scroll box, for region; -1 otherwise. */
  region: number;
  past: number;
  allowed: boolean;
  preformatted: boolean;
}

interface InPageLayout {
  documentWidth: number;
  viewportWidth: number;
  items: InPageItem[];
  /** Indexes of the content past the view's end edge that is parked outside it, not overflowing (see below). */
  offscreen: number[];
  rotation: number;
}

/**
 * Runs in the page, with the snapshot's nodes (null where one couldn't be resolved) after the
 * options. Self-contained: it is sent as source. Reads only. For each content node, it clips the
 * node's box to every ancestor that clips sideways, and reports it when it reaches past the edge of
 * a box that scrolls sideways (region) or past the page's edge. Past the page's end edge, it is:
 * - fixed: in a box fixed to the view that reaches past its edge, so scrolling can't bring it in;
 * - page: elsewhere, with the page scrolling sideways to it;
 * - clipped: elsewhere, with the root or the body hiding sideways overflow, so it can't be scrolled to;
 * - offscreen: in a box (fixed, absolute or moved by a transform) wholly past the view's edge, as a
 *   closed drawer is, where the page doesn't scroll to it; or past the edge of a page that neither
 *   scrolls nor clips sideways. That is content parked out of view, not content that didn't reflow,
 *   so it is no overflow, and the probe treats it as not shown.
 * Overflow toward the page's start (left, in a left-to-right page) can't be scrolled to and is where
 * pages park content they hide, so only the end side counts for the page.
 */
function layoutInPage(options: InPageOptions, ...nodes: (Node | null)[]): InPageLayout {
  const indexOf = new Map<Node, number>();
  nodes.forEach((node, index) => {
    if (node) indexOf.set(node, index);
  });
  const html = document.documentElement;
  const body = document.body;
  const root = document.scrollingElement ?? html;
  const viewportWidth = root.clientWidth;
  const documentWidth = root.scrollWidth;
  const clipsX = (value: string) => value === "hidden" || value === "clip";
  const scrollsX = (value: string) => value === "auto" || value === "scroll";
  // The root's overflow, or the body's when the root's is visible, is the viewport's.
  const rootX = getComputedStyle(html).overflowX;
  const viewportX = rootX !== "visible" ? rootX : body ? getComputedStyle(body).overflowX : "visible";
  const pageScrolls = documentWidth > viewportWidth + 1 && !clipsX(viewportX);
  const rtl = getComputedStyle(html).direction === "rtl";
  const tags = new Set(options.tags);
  const roles = new Set(options.roles);
  const allowed = (element: Element) => {
    for (let current: Element | null = element; current; current = current.parentElement) {
      if (tags.has(current.localName)) return true;
      const role = (current.getAttribute("role") ?? "").trim().split(/\s+/)[0] ?? "";
      if (roles.has(role)) return true;
    }
    return false;
  };
  const keyed = (element: Element) => {
    for (let current: Element | null = element; current; current = current.parentElement) {
      const index = indexOf.get(current);
      if (index !== undefined) return index;
    }
    return -1;
  };
  const fixedIn = (element: Element) => {
    for (let current: Element | null = element; current && current !== html; current = current.parentElement) {
      if (getComputedStyle(current).position === "fixed") return true;
    }
    return false;
  };
  // Whether a box around the content, out of the flow or moved by a transform, is wholly past the
  // view's end edge. A fixed box and what is in it are measured against the view, not the page.
  const parkedIn = (element: Element, fixed: boolean) => {
    let inFixed = fixed;
    for (let current: Element | null = element; current && current !== html && current !== body; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.position === "fixed" || style.position === "absolute" || style.transform !== "none" || style.translate !== "none") {
        const box = current.getBoundingClientRect();
        const shift = inFixed ? 0 : scrollX;
        if (rtl ? box.right + shift <= 1 : box.left + shift >= viewportWidth - 1) return true;
      }
      if (style.position === "fixed") inFixed = false;
    }
    return false;
  };
  const items: InPageItem[] = [];
  const offscreen: number[] = [];
  for (const index of options.items) {
    const node = nodes[index];
    if (!node) continue;
    const isText = node.nodeType === Node.TEXT_NODE;
    const element = isText ? node.parentElement : (node as Element);
    if (!element) continue;
    let rect: DOMRect;
    if (isText) {
      const range = document.createRange();
      range.selectNodeContents(node);
      rect = range.getBoundingClientRect();
    } else rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    let left = rect.left;
    let right = rect.right;
    let region: Element | null = null;
    let past = 0;
    // A text node is clipped by the element it is in; an element by the ones around it.
    for (let current = isText ? element : element.parentElement; current && current !== html && current !== body; current = current.parentElement) {
      const overflowX = getComputedStyle(current).overflowX;
      if (overflowX === "visible") continue;
      const box = current.getBoundingClientRect();
      const start = box.left + current.clientLeft;
      const end = start + current.clientWidth;
      if (scrollsX(overflowX) && current.scrollWidth > current.clientWidth + 1) {
        const over = Math.max(right - end, start - left);
        if (over > 1) {
          region = current;
          past = over;
          break;
        }
      }
      left = Math.max(left, start);
      right = Math.min(right, end);
      if (right - left <= 0) break;
    }
    if (right - left <= 0) continue; // clipped away by a box: not painted
    const preformatted = element.closest("pre, code") !== null;
    if (region) {
      items.push({ index, where: "region", region: keyed(region), past: Math.round(past), allowed: allowed(element), preformatted });
      continue;
    }
    const fixed = fixedIn(element);
    // Scrolling the page doesn't move content fixed to the view.
    const shift = fixed ? 0 : scrollX;
    const over = rtl ? -(left + shift) : right + shift - viewportWidth;
    if (over <= 1) continue;
    let where: InPageItem["where"] | "offscreen";
    if (fixed) where = parkedIn(element, true) ? "offscreen" : "fixed";
    else if (pageScrolls) where = "page";
    else if (clipsX(viewportX)) where = parkedIn(element, false) ? "offscreen" : "clipped";
    else where = "offscreen";
    if (where === "offscreen") offscreen.push(index);
    else items.push({ index, where, region: -1, past: Math.round(over), allowed: allowed(element), preformatted });
  }
  // The largest turn a transform gives the root, the body or a child of the body, from 0 to 90 degrees.
  const turnOf = (element: Element) => {
    const style = getComputedStyle(element);
    let degrees = 0;
    if (style.transform && style.transform !== "none") {
      const matrix = new DOMMatrixReadOnly(style.transform);
      degrees += (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
    }
    const rotate = /(-?[\d.]+)(deg|turn|rad|grad)\s*$/.exec(style.rotate ?? "");
    if (rotate) {
      const value = Number.parseFloat(rotate[1]!);
      degrees += rotate[2] === "turn" ? value * 360 : rotate[2] === "rad" ? (value * 180) / Math.PI : rotate[2] === "grad" ? value * 0.9 : value;
    }
    const folded = Math.abs(degrees) % 180;
    return folded > 90 ? 180 - folded : folded;
  };
  const turned = [html, ...(body ? [body, ...Array.from(body.children)] : [])];
  const rotation = Math.round(Math.max(0, ...turned.map(turnOf)));
  return { documentWidth, viewportWidth, items, offscreen, rotation };
}

/** The in-page function as sent; see colors.ts for why it is wrapped. */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${layoutInPage.toString()}).apply(this, args); }`;

const normalize = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const isControl = (node: A11yNode) => INTERACTIVE_ROLES.has(node.role);

/** Text, a control or a named image: the content whose loss 1.4.10 and 1.3.4 are about. */
function isContent(node: A11yNode): boolean {
  if (node.role === "StaticText") return normalize(node.name) !== "";
  if (node.role === "image" || node.role === "img") return normalize(node.name) !== "";
  return isControl(node);
}

/** Shown: in the tree with a box of some size that isn't wholly before the page's start. */
function shown(snapshot: A11ySnapshot, key: string): boolean {
  const bounds = snapshot.nodes[key]!.bounds;
  return visible(snapshot, key) && bounds!.x + bounds!.width > 0 && bounds!.y + bounds!.height > 0;
}

const signature = (node: A11yNode) => `${node.role}|${normalize(node.name || node.text || "")}`;

/**
 * The shown content of a snapshot, by role and name, each with its keys in document order. Keys in
 * `parked` (content the layout read found parked outside the view) aren't shown.
 */
function shownContent(snapshot: A11ySnapshot, only: (node: A11yNode) => boolean, parked: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const key of snapshot.order) {
    const node = snapshot.nodes[key]!;
    if (!only(node) || parked.has(key) || !shown(snapshot, key)) continue;
    const entry = out.get(signature(node)) ?? [];
    entry.push(key);
    out.set(signature(node), entry);
  }
  return out;
}

/** Drops each key that has an ancestor in the list: the outermost content says it. */
function outermost(snapshot: A11ySnapshot, keys: string[]): string[] {
  const set = new Set(keys);
  return keys.filter((key) => {
    for (let current = snapshot.nodes[key]?.parent; current; current = snapshot.nodes[current]?.parent) if (set.has(current)) return false;
    return true;
  });
}

/** `count` of `keys`, those whose key isn't in `other` first: a key that moved is the likelier one. */
function pick(keys: string[], count: number, other: A11ySnapshot): string[] {
  const absent = keys.filter((key) => !other.nodes[key]);
  return [...absent, ...keys.filter((key) => other.nodes[key])].slice(0, count);
}

/** The keys of each snapshot whose content the layout read found parked outside the view. */
export interface Parked {
  before: ReadonlySet<string>;
  other: ReadonlySet<string>;
}
const NONE_PARKED: Parked = { before: new Set(), other: new Set() };

/**
 * Content shown in the run's layout, before and after the probe, and not in `other`, by role and
 * name: a repeat counts. Content that changed between the two run-layout reads (a timer, a rotating
 * banner) is not counted, because nothing ties its going to the state. Content parked outside the
 * view (a closed drawer) isn't shown, so a drawer moved off screen is lost as one that is
 * `display: none` is. The read after the probe isn't measured, so the read before it limits the count.
 */
export function lostContent(before: A11ySnapshot, back: A11ySnapshot, other: A11ySnapshot, parked: Parked = NONE_PARKED): string[] {
  const inBack = shownContent(back, isContent, new Set());
  const inOther = shownContent(other, isContent, parked.other);
  const lost: string[] = [];
  for (const [sig, keys] of shownContent(before, isContent, parked.before)) {
    const count = Math.min(keys.length, inBack.get(sig)?.length ?? 0) - (inOther.get(sig)?.length ?? 0);
    if (count > 0) lost.push(...pick(keys, count, other));
  }
  const order = new Map(before.order.map((key, index) => [key, index]));
  return outermost(before, lost.sort((a, b) => order.get(a)! - order.get(b)!));
}

/** Controls shown in `other` and not in the run's layout, by role and name; parked ones aren't shown. */
export function addedControls(before: A11ySnapshot, other: A11ySnapshot, parked: Parked = NONE_PARKED): string[] {
  const inBefore = shownContent(before, isControl, parked.before);
  const added: string[] = [];
  for (const [sig, keys] of shownContent(other, isControl, parked.other)) {
    const count = keys.length - (inBefore.get(sig)?.length ?? 0);
    if (count > 0) added.push(...pick(keys, count, before));
  }
  const order = new Map(other.order.map((key, index) => [key, index]));
  return outermost(other, added.sort((a, b) => order.get(a)! - order.get(b)!));
}

/** A node as a layout or text probe names it: its key, role and scrubbed name, cut to 80 characters. */
export function layoutItem(snapshot: A11ySnapshot, key: string): LayoutItem {
  const node = snapshot.nodes[key]!;
  return { key, role: node.role, name: scrubText(node.name || node.text || "").slice(0, MAX_NAME).trim() };
}

interface Measured {
  documentWidth: number;
  viewportWidth: number;
  overflow: (LayoutOverflow & { allowed: boolean })[];
  /** Keys of the content parked outside the view: no overflow, and not shown. */
  offscreen: string[];
  rotation: number;
}

/** Reads the page's layout: its widths, the content past an edge, and the turn it gives itself. */
export async function measureLayout(page: Page, captured: CapturedTree): Promise<Measured> {
  const { snapshot } = captured;
  const keys = snapshot.order.filter((key) => captured.backendIdForKey.has(key));
  const cdp = await cdpSession(page);
  const group = `vedilo-layout-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, keys.map((key) => captured.backendIdForKey.get(key)!), group);
    const items = keys.flatMap((key, index) => (objectIds[index] && isContent(snapshot.nodes[key]!) && visible(snapshot, key) ? [index] : []));
    const { result: documentObject } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
    const options: InPageOptions = { items, tags: TWO_DIMENSIONAL_TAGS, roles: TWO_DIMENSIONAL_ROLES };
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      functionDeclaration: IN_PAGE_SOURCE,
      objectId: documentObject.objectId!,
      arguments: [{ value: options }, ...objectIds.map((objectId) => (objectId ? { objectId } : { value: null }))],
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(`reading the layout failed in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    const raw = result.value as InPageLayout;
    const overflow = raw.items.map((entry) => ({
      ...layoutItem(snapshot, keys[entry.index]!),
      where: entry.where,
      ...(entry.region >= 0 ? { regionKey: keys[entry.region]! } : {}),
      past: entry.past,
      preformatted: entry.preformatted,
      allowed: entry.allowed,
    }));
    return { documentWidth: raw.documentWidth, viewportWidth: raw.viewportWidth, overflow, offscreen: raw.offscreen.map((index) => keys[index]!), rotation: raw.rotation };
  } finally {
    await release(cdp, group);
  }
}

/** The page's layout size in CSS px and its device pixel ratio, as the page reads them. */
export interface PageLayout {
  width: number;
  height: number;
  devicePixelRatio: number;
}

/** The page's layout size, read in an isolated world the page's scripts can't reach. */
export async function pageLayout(page: Page): Promise<PageLayout> {
  const cdp = await page.context().newCDPSession(page);
  try {
    return (await evaluateIsolated(cdp, "({ width: innerWidth, height: innerHeight, devicePixelRatio })")) as PageLayout;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/**
 * Why the page isn't back at the layout and window it had before a probe changed its state: its
 * layout size, its device pixel ratio and the window size. Empty when it is back. The layout and
 * text probes throw with these, and the executor records `environment_error`.
 */
export async function notBackProblems(page: Page, start: PageLayout, viewport: { width: number; height: number } | null): Promise<string[]> {
  const end = await pageLayout(page);
  const now = page.viewportSize();
  const problems: string[] = [];
  if (end.width !== start.width || end.height !== start.height) problems.push(`the page lays out at ${end.width} by ${end.height} pixels, not ${start.width} by ${start.height}`);
  if (end.devicePixelRatio !== start.devicePixelRatio) problems.push(`the device pixel ratio is ${end.devicePixelRatio}, not ${start.devicePixelRatio}`);
  if (viewport && (now?.width !== viewport.width || now?.height !== viewport.height)) problems.push(`the window is ${now?.width} by ${now?.height}, not ${viewport.width} by ${viewport.height}`);
  return problems;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface StateVisit {
  before: CapturedTree;
  /** The page in the other state; undefined when it didn't get there. */
  other?: CapturedTree;
  back: CapturedTree;
  check: { reached: boolean; problems: string[] };
  runLayout: { width: number; height: number };
  /** What `read` returned before the state and in it (undefined when not reached). */
  readBefore: Measured;
  readOther?: Measured;
}

/**
 * Reads the page, puts it in `state`, reads it there when it got there, puts it back, and checks
 * it is back at its size. Throws when it isn't: nothing measured after that can be trusted.
 */
async function visitState(page: Page, name: string, chooseState: (layout: PageLayout) => RunState, options: LayoutOptions): Promise<StateVisit & { state: RunState }> {
  const waitMs = options.waitMs ?? LAYOUT_DEFAULTS.waitMs;
  const apply = options.apply ?? applyState;
  const viewport = page.viewportSize();
  const start = await pageLayout(page);
  const state = chooseState(start);
  const before = await captureTree(page);
  const readBefore = await measureLayout(page, before);
  const applied = await apply(page, state);
  let other: CapturedTree | undefined;
  let readOther: Measured | undefined;
  let check: StateVisit["check"];
  try {
    await sleep(waitMs);
    check = await stateReached(page, state);
    if (check.reached) {
      other = await captureTree(page);
      readOther = await measureLayout(page, other);
    }
  } finally {
    await applied.undo();
  }
  await sleep(waitMs);
  const problems = await notBackProblems(page, start, viewport);
  if (problems.length > 0) throw new Error(`the ${name} probe couldn't put the page back: ${problems.join("; ")}`);
  const back = await captureTree(page);
  return { state, before, back, check: { reached: check.reached, problems: check.problems }, runLayout: { width: start.width, height: start.height }, readBefore, ...(other ? { other } : {}), ...(readOther ? { readOther } : {}) };
}

/** What both probes compare: the content lost in the other state, and the controls it added. */
function comparison(visit: StateVisit & { state: RunState }) {
  const other = visit.other?.snapshot;
  const parked: Parked = { before: new Set(visit.readBefore.offscreen), other: new Set(visit.readOther?.offscreen ?? []) };
  const lost = other ? lostContent(visit.before.snapshot, visit.back.snapshot, other, parked).slice(0, MAX_LAYOUT_ITEMS) : [];
  const added = other ? addedControls(visit.before.snapshot, other, parked).slice(0, MAX_LAYOUT_ITEMS).map((key) => layoutItem(other, key)) : [];
  return { state: visit.state, runLayout: visit.runLayout, reached: visit.check.reached, problems: visit.check.problems, lost, addedControls: added };
}

/**
 * The reflow probe's result. Content out of view past the edge at 320 (clipped, or in a box fixed
 * to the view) that was out of view the same way in the run's layout too (a slide parked past the
 * edge) isn't counted: 320 didn't hide it.
 */
export function reflowResult(visit: StateVisit & { state: RunState }): Omit<ReflowProbe, "evidence"> {
  const base = comparison(visit);
  const read = visit.readOther;
  if (!read || !visit.other) return { kind: "reflow", documentWidth: 0, viewportWidth: 0, overflow: [], allowedOverflow: 0, offscreen: 0, ...base };
  const outOfView = (entry: LayoutOverflow) => entry.where === "clipped" || entry.where === "fixed";
  const outOfViewKey = (entry: LayoutOverflow, snapshot: A11ySnapshot) => `${entry.where}|${signature(snapshot.nodes[entry.key]!)}`;
  const hiddenBefore = new Set(visit.readBefore.overflow.filter(outOfView).map((entry) => outOfViewKey(entry, visit.before.snapshot)));
  const counted = read.overflow.filter((entry) => !(outOfView(entry) && hiddenBefore.has(outOfViewKey(entry, visit.other!.snapshot))));
  const outer = new Set(outermost(visit.other.snapshot, counted.filter((entry) => !entry.allowed).map((entry) => entry.key)));
  const overflow = counted.filter((entry) => !entry.allowed && outer.has(entry.key)).slice(0, MAX_LAYOUT_ITEMS).map(({ allowed: _allowed, ...entry }) => entry);
  const offscreen = outermost(visit.other.snapshot, read.offscreen).length;
  return { kind: "reflow", documentWidth: read.documentWidth, viewportWidth: read.viewportWidth, overflow, allowedOverflow: counted.filter((entry) => entry.allowed).length, offscreen, ...base };
}

async function observeLayout(page: Page, context: ObserveContext, name: "reflow" | "orientation", chooseState: (layout: PageLayout) => RunState, options: LayoutOptions): Promise<Observed> {
  const stepId = nextStepId(context);
  const visit = await visitState(page, name, chooseState, options);
  const prefix = `${context.flowId}-${stepId}`;
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, visit.before.snapshot)];
  const probeEvidence = visit.other ? [await context.evidence.putSnapshot(`${prefix}-${name}-${visit.state.id}.json`, visit.other.snapshot)] : [];
  const probe: ProbeResult = name === "reflow"
    ? { ...reflowResult(visit), evidence: probeEvidence }
    : { kind: "orientation", rotation: { from: visit.readBefore.rotation, to: visit.readOther?.rotation ?? 0 }, ...comparison(visit), evidence: probeEvidence };
  const intent = name === "reflow"
    ? `compare the page at ${visit.state.viewport.width} pixels wide with its layout at ${visit.runLayout.width}`
    : `compare the page in ${visit.state.viewport.height > visit.state.viewport.width ? "portrait" : "landscape"} with its own orientation`;
  return { observation: stepObservation(context, stepId, intent, { after: visit.before.snapshot, probes: [probe], evidence: [...evidence, ...probeEvidence] }), tree: visit.back };
}

/**
 * The reflow plan probe: the page at small-320 next to the run's layout. Its observation's view is
 * the page as the probe found it. Throws when the page isn't back at its size afterwards.
 */
export function observeReflow(page: Page, context: ObserveContext, options: LayoutOptions = {}): Promise<Observed> {
  return observeLayout(page, context, "reflow", () => RUN_STATES["small-320"], options);
}

/**
 * The orientation plan probe: the page in portrait next to the run's landscape layout, or in a
 * desktop landscape when the run is in portrait. Throws when the page isn't back at its size.
 */
export function observeOrientation(page: Page, context: ObserveContext, options: LayoutOptions = {}): Promise<Observed> {
  return observeLayout(page, context, "orientation", (layout) => (layout.height > layout.width ? RUN_STATES["desktop-1280"] : RUN_STATES.portrait), options);
}
