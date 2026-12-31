// The text-resize and text-spacing probes (decision #144; 1.4.4 Resize Text and 1.4.12 Text
// Spacing). Each puts the page in a run state with `applyState` (states.ts): zoom-200, the desktop
// window at 200% browser zoom, or text-spacing, the 1.4.12 values on every element. It measures that
// the page got there with `stateReached`, and compares the page's text there with the run's own
// layout. It sends no input: the only change is the zoom or a stylesheet, and the page is checked to
// be back afterwards (its size, its zoom and its text's spacing). A page that isn't back throws, and
// the executor records `environment_error`.
//
// The probe measures the same text nodes of the view three times, with one read-only call in the
// page each time (as the layout probes do, layout.ts): in the run's layout, in the state, and once
// put back. So text is matched across the states exactly, by node, not by its name. It reports:
// - text cut off in the state and not in the run's layout: by a box that hides its overflow, or by
//   the view's edge where the page hides its overflow or the text is in a box fixed to the view;
// - pairs of texts that overlap in the state and not in the run's layout.
// Text that isn't the same in both run-layout reads (a timer, a rotating banner) isn't counted.

import type { CDPSession, Page } from "playwright";
import { RUN_STATES, type A11ySnapshot, type ProbeResult, type RunState, type TextClip, type TextComparison, type TextOverlap } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { layoutItem, notBackProblems, pageLayout } from "./layout.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { applyState, stateReached, type AppliedState } from "./states.ts";
import { visible } from "./tree.ts";

export type TextResizeProbe = Extract<ProbeResult, { kind: "text-resize" }>;
export type TextSpacingProbe = Extract<ProbeResult, { kind: "text-spacing" }>;

export interface TextOptions {
  /** How long to let the page answer the state (resize listeners, transitions) before reading it. */
  waitMs?: number;
  /** Puts the page in a state; `applyState` unless a test replaces it. */
  apply?: (page: Page, state: RunState) => Promise<AppliedState>;
}

export const TEXT_DEFAULTS = { waitMs: 300 } as const;
/** The most texts a probe measures, in document order; the rest are counted in `notCompared`. */
export const MAX_TEXTS = 2000;
/** The most items a list in a text probe result holds. */
export const MAX_TEXT_ITEMS = 50;
/** A line of text is cut off when at least this share of its box isn't shown. */
export const CLIPPED_SHARE = 0.25;
/** Two texts overlap when a box of each shares at least this share of the smaller box's area. */
export const OVERLAP_SHARE = 0.25;

/** One line box of a text, after clipping: left, top, right, bottom, in document px (view px when fixed). */
type Box = [number, number, number, number];

interface InPageText {
  /** `gone`: no longer in the document; `hidden`: no box, or not visible; `shown`: painted, though maybe cut off. */
  status: "gone" | "hidden" | "shown";
  /** In a box fixed to the view: its boxes are in view px, and scrolling doesn't move them. */
  fixed: boolean;
  /** The line boxes, cut to what is shown. */
  boxes: Box[];
  /** Some line box has at least CLIPPED_SHARE of its area cut off. */
  clipped: boolean;
  hiddenShare: number;
  by: "box" | "view" | null;
  /** The computed spacing of the text's element, to tell that the page is back. */
  spacing: string;
}

/**
 * Runs in the page with the text nodes (null where one couldn't be resolved) after the options.
 * Self-contained: it is sent as source. Reads only. For each text, it takes its line boxes (through
 * a Range) and cuts each to the boxes that clip it:
 * - each element around it that hides its overflow on an axis (`hidden` or `clip`), up to the first
 *   that scrolls on that axis, since scrolling brings in what is past that one's edge. An element
 *   taken out of the flow is clipped only from its containing block out, as CSS does;
 * - the view, on an axis where the page hides its overflow (the root's overflow, or the body's when
 *   the root's is visible), or on both axes for text in a box fixed to the view; either way only on
 *   an axis no element around the text scrolls on.
 */
function textInPage(options: { clippedShare: number }, ...nodes: (Node | null)[]): InPageText[] {
  const html = document.documentElement;
  const body = document.body;
  const clips = (value: string) => value === "hidden" || value === "clip";
  const scrolls = (value: string) => value === "auto" || value === "scroll";
  const htmlStyle = getComputedStyle(html);
  const bodyPropagates = htmlStyle.overflowX === "visible" && htmlStyle.overflowY === "visible";
  const viewStyle = bodyPropagates && body ? getComputedStyle(body) : htmlStyle;
  const viewClipsX = clips(viewStyle.overflowX);
  const viewClipsY = clips(viewStyle.overflowY);
  const viewWidth = (document.scrollingElement ?? html).clientWidth;
  const viewHeight = (document.scrollingElement ?? html).clientHeight;
  type Cut = { x?: [number, number]; y?: [number, number]; by: "box" | "view" };
  const cache = new Map<Element, { cuts: Cut[]; fixed: boolean }>();
  // The cuts around an element, in view px, and whether it is in a box fixed to the view.
  const cutsOf = (element: Element) => {
    const known = cache.get(element);
    if (known) return known;
    const cuts: Cut[] = [];
    let openX = true;
    let openY = true;
    // Which ancestors clip the current element: all in the flow; from its containing block out otherwise.
    let mode: "flow" | "absolute" | "fixed" = "flow";
    for (let current: Element | null = element; current && current !== html; current = current.parentElement) {
      const style = getComputedStyle(current);
      const containing = style.position !== "static" || style.transform !== "none" || style.contain.includes("paint");
      const applies = mode === "flow" || (mode === "absolute" && containing) || (mode === "fixed" && (style.transform !== "none" || style.contain.includes("paint")));
      if (applies) {
        mode = "flow";
        if (!(current === body && bodyPropagates)) {
          const box = current.getBoundingClientRect();
          const left = box.left + current.clientLeft;
          const top = box.top + current.clientTop;
          const cut: Cut = { by: "box" };
          if (openX && clips(style.overflowX)) cut.x = [left, left + current.clientWidth];
          if (openY && clips(style.overflowY)) cut.y = [top, top + current.clientHeight];
          if (cut.x || cut.y) cuts.push(cut);
          if (scrolls(style.overflowX)) openX = false;
          if (scrolls(style.overflowY)) openY = false;
        }
        // Who clips this element: its containing block and what is around it.
        if (style.position === "fixed") mode = "fixed";
        else if (style.position === "absolute") mode = "absolute";
      }
    }
    const fixed = mode === "fixed";
    // A box fixed to the view can't be scrolled past the view's edge, and what the page hides past
    // that edge can't be scrolled to (that view starts at the page's start). Either way, only on an
    // axis no box on the way up scrolls on: scrolling that box brings the text in.
    const view: Cut = { by: "view" };
    if (openX && (fixed || viewClipsX)) view.x = fixed ? [0, viewWidth] : [-scrollX, viewWidth - scrollX];
    if (openY && (fixed || viewClipsY)) view.y = fixed ? [0, viewHeight] : [-scrollY, viewHeight - scrollY];
    if (view.x || view.y) cuts.push(view);
    const out = { cuts, fixed };
    cache.set(element, out);
    return out;
  };
  return nodes.map((node) => {
    if (!node || !node.isConnected) return { status: "gone", fixed: false, boxes: [], clipped: false, hiddenShare: 0, by: null, spacing: "" };
    const element = node.parentElement;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = element ? Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0) : [];
    const style = element ? getComputedStyle(element) : null;
    const paragraph = element?.closest("p");
    const spacing = style ? [style.lineHeight, style.letterSpacing, style.wordSpacing, paragraph ? getComputedStyle(paragraph).marginBottom : ""].join("|") : "";
    if (!element || !style || lines.length === 0 || style.visibility !== "visible") return { status: "hidden", fixed: false, boxes: [], clipped: false, hiddenShare: 0, by: null, spacing };
    const { cuts, fixed } = cutsOf(element);
    const shiftX = fixed ? 0 : scrollX;
    const shiftY = fixed ? 0 : scrollY;
    const boxes: Box[] = [];
    let total = 0;
    let shown = 0;
    let clipped = false;
    let by: "box" | "view" | null = null;
    for (const line of lines) {
      let [left, top, right, bottom] = [line.left, line.top, line.right, line.bottom];
      let cutBy: "box" | "view" | null = null;
      for (const cut of cuts) {
        const [l, t, r, b] = [left, top, right, bottom];
        if (cut.x) [left, right] = [Math.max(left, cut.x[0]), Math.min(right, cut.x[1])];
        if (cut.y) [top, bottom] = [Math.max(top, cut.y[0]), Math.min(bottom, cut.y[1])];
        if (cutBy === null && (left > l + 0.5 || top > t + 0.5 || right < r - 0.5 || bottom < b - 0.5)) cutBy = cut.by;
        if (right <= left || bottom <= top) break;
      }
      const area = line.width * line.height;
      const kept = right > left && bottom > top ? (right - left) * (bottom - top) : 0;
      total += area;
      shown += kept;
      if (area - kept >= options.clippedShare * area) {
        clipped = true;
        by ??= cutBy;
      }
      if (kept > 0) boxes.push([left + shiftX, top + shiftY, right + shiftX, bottom + shiftY]);
    }
    const hiddenShare = total > 0 ? Math.round((1 - shown / total) * 100) / 100 : 0;
    return { status: "shown", fixed, boxes, clipped, hiddenShare, by, spacing };
  });
}

/** The in-page function as sent; see colors.ts for why it is wrapped. */
const IN_PAGE_SOURCE = `function (...args) { const __name = (target) => target; return (${textInPage.toString()}).apply(this, args); }`;

/** Calls the in-page reader on the texts' objects, which stay valid across the probe in one object group. */
async function readTexts(cdp: CDPSession, documentId: string, objectIds: (string | undefined)[]): Promise<InPageText[]> {
  const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
    functionDeclaration: IN_PAGE_SOURCE,
    objectId: documentId,
    arguments: [{ value: { clippedShare: CLIPPED_SHARE } }, ...objectIds.map((objectId) => (objectId ? { objectId } : { value: null }))],
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(`reading the text failed in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
  return result.value as InPageText[];
}

const intersection = (a: Box, b: Box) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (box: Box) => (box[2] - box[0]) * (box[3] - box[1]);

/**
 * The pairs of shown texts (indexes, the lower first) with a line box each that overlap by at least
 * OVERLAP_SHARE of the smaller box, and by how much. Texts in a box fixed to the view are compared
 * only with each other, since where they sit over the page depends on the scroll.
 */
export function overlappingTexts(texts: Pick<InPageText, "status" | "fixed" | "boxes">[]): Map<string, number> {
  const boxes = texts.flatMap((text, index) => (text.status === "shown" ? text.boxes.map((box) => ({ index, fixed: text.fixed, box })) : []));
  boxes.sort((a, b) => a.box[1] - b.box[1]);
  const pairs = new Map<string, number>();
  const open: typeof boxes = [];
  for (const entry of boxes) {
    // A box that ends above this one's top can't overlap it or any box after it.
    for (let index = open.length - 1; index >= 0; index -= 1) if (open[index]!.box[3] <= entry.box[1]) open.splice(index, 1);
    for (const other of open) {
      if (other.index === entry.index || other.fixed !== entry.fixed) continue;
      const shared = intersection(other.box, entry.box);
      if (shared <= 0 || shared < OVERLAP_SHARE * Math.min(area(other.box), area(entry.box))) continue;
      const key = other.index < entry.index ? `${other.index},${entry.index}` : `${entry.index},${other.index}`;
      pairs.set(key, Math.max(pairs.get(key) ?? 0, Math.round(shared)));
    }
    open.push(entry);
  }
  return pairs;
}

/** The three reads of the texts: in the run's layout, in the state (absent when not reached), and put back. */
export interface TextReads {
  keys: string[];
  before: InPageText[];
  state?: InPageText[];
  back: InPageText[];
  /** Shown texts in the view past MAX_TEXTS, which weren't measured. */
  overCap: number;
}

/**
 * The comparison of the three reads: the text shown in the run's layout in both reads, and what
 * changed for it in the state. Text cut off or overlapping in the state counts only when it wasn't
 * in either run-layout read.
 */
export function compareTexts(snapshot: A11ySnapshot, reads: TextReads): Pick<TextComparison, "compared" | "clipped" | "overlaps" | "hidden" | "unsteady" | "notCompared"> {
  const { before, back, keys } = reads;
  const state = reads.state;
  if (!state) return { compared: 0, clipped: [], overlaps: [], hidden: 0, unsteady: 0, notCompared: 0 };
  const steady = new Set<number>();
  let unsteady = 0;
  let notCompared = reads.overCap;
  let hidden = 0;
  before.forEach((text, index) => {
    if (text.status !== "shown") return;
    const after = back[index]!;
    const inState = state[index]!;
    // The page replaced the node during the probe: there is nothing to compare it with.
    if (after.status === "gone" || inState.status === "gone") notCompared += 1;
    else if (after.status !== "shown" || after.clipped !== text.clipped) unsteady += 1;
    else if (inState.status === "hidden") hidden += 1;
    else steady.add(index);
  });
  const clipped: TextClip[] = [...steady]
    .filter((index) => state[index]!.clipped && !before[index]!.clipped && !back[index]!.clipped)
    .map((index) => ({ ...layoutItem(snapshot, keys[index]!), hiddenShare: state[index]!.hiddenShare, by: state[index]!.by ?? "box" }));
  const runPairs = [overlappingTexts(before), overlappingTexts(back)];
  const found: { first: number; second: number; area: number }[] = [];
  for (const [pair, shared] of overlappingTexts(state)) {
    const [first, second] = pair.split(",").map(Number) as [number, number];
    if (steady.has(first) && steady.has(second) && !runPairs.some((pairs) => pairs.has(pair))) found.push({ first, second, area: shared });
  }
  found.sort((a, b) => a.first - b.first || a.second - b.second);
  const overlaps: TextOverlap[] = found.map((entry) => ({ first: layoutItem(snapshot, keys[entry.first]!), second: layoutItem(snapshot, keys[entry.second]!), area: entry.area }));
  return { compared: steady.size, clipped: clipped.slice(0, MAX_TEXT_ITEMS), overlaps: overlaps.slice(0, MAX_TEXT_ITEMS), hidden, unsteady, notCompared };
}

/** The view's texts the probe measures: non-empty `StaticText` with a box, in document order. */
function textKeys(captured: CapturedTree): string[] {
  const { snapshot } = captured;
  return snapshot.order.filter((key) => {
    const node = snapshot.nodes[key]!;
    return node.role === "StaticText" && (node.name || node.text || "").trim() !== "" && captured.backendIdForKey.has(key) && visible(snapshot, key);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface TextVisit {
  state: RunState;
  before: CapturedTree;
  other?: CapturedTree;
  back: CapturedTree;
  check: { reached: boolean; problems: string[] };
  runLayout: { width: number; height: number };
  reads: TextReads;
}

/**
 * Reads the view's text, puts the page in `state`, reads it there when it got there, puts it back,
 * reads it again, and checks that the page is back: its size, zoom and window, and the spacing of
 * every text still there. Throws when it isn't.
 */
async function visitState(page: Page, name: string, state: RunState, options: TextOptions): Promise<TextVisit> {
  const waitMs = options.waitMs ?? TEXT_DEFAULTS.waitMs;
  const apply = options.apply ?? applyState;
  const viewport = page.viewportSize();
  const start = await pageLayout(page);
  const before = await captureTree(page);
  const all = textKeys(before);
  const keys = all.slice(0, MAX_TEXTS);
  const cdp = await cdpSession(page);
  const group = `vedilo-text-${Math.random().toString(36).slice(2)}`;
  try {
    const objectIds = await resolveNodes(cdp, keys.map((key) => before.backendIdForKey.get(key)!), group);
    const { result: documentObject } = await cdp.send("Runtime.evaluate", { expression: "document", objectGroup: group });
    const read = () => readTexts(cdp, documentObject.objectId!, objectIds);
    const readBefore = await read();
    const applied = await apply(page, state);
    let other: CapturedTree | undefined;
    let readState: InPageText[] | undefined;
    let check: TextVisit["check"];
    try {
      await sleep(waitMs);
      check = await stateReached(page, state);
      if (check.reached) {
        readState = await read();
        other = await captureTree(page);
      }
    } finally {
      await applied.undo();
    }
    await sleep(waitMs);
    const problems = await notBackProblems(page, start, viewport);
    const readBack = await read();
    const respaced = readBack.filter((text, index) => text.status !== "gone" && readBefore[index]!.status !== "gone" && text.spacing !== readBefore[index]!.spacing).length;
    if (respaced > 0) problems.push(`${respaced} of ${keys.length} texts don't have the spacing they had`);
    if (problems.length > 0) throw new Error(`the ${name} probe couldn't put the page back: ${problems.join("; ")}`);
    const back = await captureTree(page);
    const reads: TextReads = { keys, before: readBefore, back: readBack, overCap: all.length - keys.length, ...(readState ? { state: readState } : {}) };
    return { state, before, back, check: { reached: check.reached, problems: check.problems }, runLayout: { width: start.width, height: start.height }, reads, ...(other ? { other } : {}) };
  } finally {
    await release(cdp, group);
  }
}

/**
 * The named state at the run's own window size: zoom and spacing change nothing else, so the text
 * is compared with the same window. A page with no fixed viewport gets the named state as it is.
 */
function atRunSize(page: Page, named: RunState): RunState {
  const window = page.viewportSize();
  return window ? { ...named, viewport: { width: window.width, height: window.height } } : named;
}

async function observeText(page: Page, context: ObserveContext, name: "text-resize" | "text-spacing", named: RunState, options: TextOptions): Promise<Observed> {
  const stepId = nextStepId(context);
  const state = atRunSize(page, named);
  const visit = await visitState(page, name, state, options);
  const prefix = `${context.flowId}-${stepId}`;
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, visit.before.snapshot)];
  const probeEvidence = visit.other ? [await context.evidence.putSnapshot(`${prefix}-${name}-${state.id}.json`, visit.other.snapshot)] : [];
  const comparison: TextComparison = {
    state,
    runLayout: visit.runLayout,
    reached: visit.check.reached,
    problems: visit.check.problems,
    ...compareTexts(visit.before.snapshot, visit.reads),
    evidence: probeEvidence,
  };
  const probe: ProbeResult = { kind: name, ...comparison };
  const intent = name === "text-resize" ? "compare the page's text at 200% zoom with its own layout" : "compare the page's text with the 1.4.12 text spacing with its own layout";
  return { observation: stepObservation(context, stepId, intent, { after: visit.before.snapshot, probes: [probe], evidence: [...evidence, ...probeEvidence] }), tree: visit.back };
}

/**
 * The text-resize plan probe: the page's text at 200% zoom (zoom-200) next to the run's layout. Its
 * observation's view is the page as the probe found it. Throws when the page isn't back afterwards.
 */
export function observeTextResize(page: Page, context: ObserveContext, options: TextOptions = {}): Promise<Observed> {
  return observeText(page, context, "text-resize", RUN_STATES["zoom-200"], options);
}

/**
 * The text-spacing plan probe: the page's text with the 1.4.12 spacing (text-spacing) next to the
 * run's layout. Throws when the page isn't back afterwards, its spacing included.
 */
export function observeTextSpacing(page: Page, context: ObserveContext, options: TextOptions = {}): Promise<Observed> {
  return observeText(page, context, "text-spacing", RUN_STATES["text-spacing"], options);
}
