// The hover and focus probe (WCAG 1.4.13, Content on Hover or Focus). It moves the real pointer
// onto a capped set of candidates, then Tabs through the page, and diffs the tree each time to see
// whether new content appeared. On content that did, it tests the three conditions:
// - persistent: still there after a wait, with the pointer or focus left in place;
// - hoverable: still there once the pointer moves onto its box (pointer only);
// - dismissible: Escape, with the pointer and focus left in place, hides it.
// Before any of them, the probe checks that the element showed the content, and not a timer: the
// pointer goes to rest (or Tab moves focus on), the content must go and stay gone, and it must come
// back when the pointer (or focus) returns. Content that doesn't come back is dropped. Content that
// stays once the pointer has left gets a result with `reproduced: false` and no condition tested.
// Persistence is tested first: content that hides itself would otherwise read as not hoverable or
// as dismissed. Afterwards the page is put back (pointer at rest, focus by Tab, scroll) and checked;
// a page that isn't back is an error, which the executor records as a TestFailure.
//
// Input is trusted only: page.mouse and page.keyboard. Page functions only read. Browser `title`
// tooltips never show up here: the browser draws them, so they never enter the page's tree.

import type { Page } from "playwright";
import type { A11ySnapshot, Bounds, EvidenceRef, ProbeResult } from "@ally-ai/shared";
import { callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import { diffSnapshots } from "./diff.ts";
import type { EvidenceStore } from "./evidence.ts";
import { focusedBackendId, returnFocus } from "./focus.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { fieldValueFacts, scrollTo } from "./probes.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

export type HoverContentProbe = Extract<ProbeResult, { kind: "hover-content" }>;

export interface HoverOptions {
  /** Candidates the pointer is moved onto, at most. */
  maxPointer?: number;
  /** Tab stops tried, at most. */
  maxTab?: number;
  /** How long content gets to appear after the pointer or focus arrives. */
  showWaitMs?: number;
  /** How long the pointer stays on the content, and how long Escape gets to act. */
  holdMs?: number;
  /** How long content must stay to count as persistent. */
  persistMs?: number;
  /** How long content gets to go away once the pointer is at rest. */
  hideWaitMs?: number;
  /** Where the content snapshots go; none are stored without it. */
  evidence?: EvidenceStore;
  /** Prefix of the evidence file names. */
  prefix?: string;
}

export const HOVER_DEFAULTS = { maxPointer: 20, maxTab: 20, showWaitMs: 400, holdMs: 300, persistMs: 2000, hideWaitMs: 1000 } as const;

/** What the probe did to the page, and whether each part of it was put back. */
export interface HoverRestore {
  focus: boolean;
  scroll: boolean;
  viewport: boolean;
  /** Every field has the value, or checked state, it had before. */
  fields: boolean;
  /** No content the probe opened is still showing. */
  content: boolean;
}

export interface HoverRun {
  /** The tree as the probe found it. */
  baseline: CapturedTree;
  /** The tree once the page was put back. */
  final: CapturedTree;
  results: HoverContentProbe[];
  pointerTried: number;
  tabTried: number;
  restore: HoverRestore;
}

const POINTER_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "slider", "spinbutton", "switch", "tab",
  "menuitem", "img", "image",
]);
/** Roles of what content can cover: text and controls, not the containers around them. */
const COVERABLE_ROLES = new Set([...POINTER_ROLES, "StaticText", "heading"]);

// A content root can be a text node, which has no getBoundingClientRect: a Range measures it. A
// node neither can measure (a doctype) is null, so one odd node never aborts the probe.
const RECTS_FN = `function () {
  return Array.from(arguments).map((node) => {
    if (!node || !node.isConnected) return null;
    try {
      let r;
      if (node.nodeType === 1) r = node.getBoundingClientRect(); // an element; 1, not the page's own Node global
      else {
        const range = document.createRange();
        range.selectNodeContents(node);
        r = range.getBoundingClientRect();
      }
      return r.width > 0 && r.height > 0 ? [r.left, r.top, r.width, r.height] : null;
    } catch {
      return null;
    }
  });
}`;

// A point in the viewport where nothing but the page itself is under the pointer, so resting
// there hovers nothing. Reads only.
const REST_FN = `(() => {
  const w = innerWidth, h = innerHeight;
  const points = [[1, 1], [w - 2, 1], [1, h - 2], [w - 2, h - 2], [Math.floor(w / 2), h - 2], [w - 2, Math.floor(h / 2)], [1, Math.floor(h / 2)], [Math.floor(w / 2), 1]];
  for (const [x, y] of points) {
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === document.documentElement || hit === document.body) return [x, y];
  }
  return [1, 1];
})()`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const visible = (snapshot: A11ySnapshot, key: string) => {
  const bounds = snapshot.nodes[key]?.bounds;
  return bounds !== undefined && bounds.width > 0 && bounds.height > 0;
};

function isWithin(snapshot: A11ySnapshot, key: string, container: string): boolean {
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) if (current === container) return true;
  return false;
}

/** The outermost visible nodes in `after` that `before` didn't have, outside `trigger`. */
export function newContent(before: A11ySnapshot, after: A11ySnapshot, trigger: string): string[] {
  const added = new Set(diffSnapshots(before, after).added.filter((key) => visible(after, key) && !isWithin(after, key, trigger)));
  return [...added].filter((key) => {
    for (let parent = after.nodes[key]!.parent; parent; parent = after.nodes[parent]?.parent) if (added.has(parent)) return false;
    return true;
  });
}

/** True when any of `keys` is in the snapshot and visible. */
const showing = (snapshot: A11ySnapshot, keys: string[]) => keys.some((key) => visible(snapshot, key));

export function unionBounds(snapshot: A11ySnapshot, keys: string[]): Bounds {
  const boxes = keys.map((key) => snapshot.nodes[key]?.bounds).filter((bounds): bounds is Bounds => bounds !== undefined);
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** True when `bounds` overlaps text or a control in `snapshot` that is neither the content nor around it. */
export function coversOther(snapshot: A11ySnapshot, content: string[], bounds: Bounds): boolean {
  return snapshot.order.some((key) => {
    const node = snapshot.nodes[key]!;
    if (!COVERABLE_ROLES.has(node.role) || !node.bounds || !visible(snapshot, key)) return false;
    if (content.some((root) => isWithin(snapshot, key, root) || isWithin(snapshot, root, key))) return false;
    const width = Math.min(bounds.x + bounds.width, node.bounds.x + node.bounds.width) - Math.max(bounds.x, node.bounds.x);
    const height = Math.min(bounds.y + bounds.height, node.bounds.y + node.bounds.height) - Math.max(bounds.y, node.bounds.y);
    return width > 1 && height > 1;
  });
}

/** Elements that may show content on hover: controls, images and anything described by another element. */
function pointerCandidates(tree: CapturedTree, limit: number): string[] {
  const { nodes, order } = tree.snapshot;
  const eligible = order.filter((key) => {
    const node = nodes[key]!;
    if (!visible(tree.snapshot, key) || node.states.disabled || !tree.backendIdForKey.has(key)) return false;
    return POINTER_ROLES.has(node.role) || node.states.focusable === true || node.relations.describedBy.length > 0;
  });
  // Elements described by another element first: that is how a tooltip is wired.
  const described = new Set(eligible.filter((key) => nodes[key]!.relations.describedBy.length > 0));
  return [...described, ...eligible.filter((key) => !described.has(key))].slice(0, limit);
}

/** Viewport rects of `keys`, null for each one that is gone or has no box. */
async function liveRects(page: Page, tree: CapturedTree, keys: string[]): Promise<(Rect | null)[]> {
  const ids = keys.map((key) => tree.backendIdForKey.get(key));
  const present = ids.flatMap((id, index) => (id === undefined ? [] : [{ id, index }]));
  const out: (Rect | null)[] = keys.map(() => null);
  if (present.length === 0) return out;
  const cdp = await cdpSession(page);
  const group = `ally-hover-${Math.random().toString(36).slice(2)}`;
  try {
    const objects = await resolveNodes(cdp, present.map((entry) => entry.id), group);
    const usable = objects.flatMap((objectId, index) => (objectId ? [{ objectId, index: present[index]!.index }] : []));
    if (usable.length === 0) return out;
    const rects = await callWithObjects<(Rect | null)[]>(cdp, RECTS_FN, usable.map((entry) => entry.objectId));
    usable.forEach((entry, index) => (out[entry.index] = rects[index] ?? null));
    return out;
  } finally {
    await release(cdp, group);
  }
}

// Keeps the DOM parents of the content's roots, read while the content shows. Returns no parents
// for a root that is already gone.
const PARENTS_FN = `function () {
  return { parents: [...new Set(Array.from(arguments).map((node) => node && node.parentNode).filter(Boolean))] };
}`;
// Starts watching those parents: the page adding an element or a non-empty text as a child of one,
// or changing the text of a child, marks the content's place as changed. Removals and attributes
// don't, so content that fades out or is taken out of the page leaves the place unchanged.
const WATCH_FN = `function () {
  const state = this;
  state.changed = false;
  const counts = (node) => node.nodeType === 1 || (node.nodeType === 3 && node.data.trim() !== "");
  state.observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "childList" && state.parents.includes(record.target) && Array.from(record.addedNodes).some(counts)) state.changed = true;
      if (record.type === "characterData" && state.parents.includes(record.target.parentNode) && counts(record.target)) state.changed = true;
    }
  });
  for (const parent of state.parents) state.observer.observe(parent, { childList: true, characterData: true, subtree: true });
}`;
const STOP_FN = `function () {
  if (this.observer) this.observer.disconnect();
  return this.changed === true;
}`;

/**
 * Watches the place `content` showed in, from inside the page, so a change the page makes there
 * by itself is seen however slowly the probe samples the tree. `prepare` reads the content's
 * parents while it shows; `start` begins watching once it has gone; `stop` says whether anything
 * new was put there since. A part that fails (the content had no DOM node) leaves it unwatched:
 * `stop` then says false and the probe decides by its samples alone.
 */
async function placeWatch(page: Page, tree: CapturedTree, content: string[]) {
  const cdp = await cdpSession(page);
  const group = `ally-hover-watch-${Math.random().toString(36).slice(2)}`;
  let handle: string | undefined;
  const call = async (fn: string, returnByValue: boolean) => {
    if (!handle) return undefined;
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: fn, objectId: handle, returnByValue });
    return exceptionDetails ? undefined : result;
  };
  try {
    const ids = content.flatMap((key) => tree.backendIdForKey.get(key) ?? []);
    const objects = (await resolveNodes(cdp, ids, group)).filter((id): id is string => id !== undefined);
    if (objects.length > 0) {
      const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
        functionDeclaration: PARENTS_FN, objectId: objects[0], arguments: objects.map((objectId) => ({ objectId })), returnByValue: false,
      });
      if (!exceptionDetails) handle = result.objectId;
    }
  } catch {
    handle = undefined;
  }
  return {
    start: async () => void (await call(WATCH_FN, true).catch(() => undefined)),
    stop: async (): Promise<boolean> => {
      try {
        return (await call(STOP_FN, true))?.value === true;
      } catch {
        return false;
      } finally {
        await release(cdp, group);
      }
    },
  };
}

type Rect = [number, number, number, number];
const inViewport = ([x, y]: [number, number], viewport: [number, number]) => x >= 0 && y >= 0 && x < viewport[0] && y < viewport[1];

/** The union of `rects` as left, top, right and bottom, or null when none has a box. */
function unionRect(rects: (Rect | null)[]): [number, number, number, number] | null {
  const boxes = rects.filter((rect): rect is Rect => rect !== null);
  if (boxes.length === 0) return null;
  return [
    Math.min(...boxes.map((box) => box[0])),
    Math.min(...boxes.map((box) => box[1])),
    Math.max(...boxes.map((box) => box[0] + box[2])),
    Math.max(...boxes.map((box) => box[1] + box[3])),
  ];
}

/** The centre of the union of `rects`, when it lies inside the viewport. */
function centreIn(rects: (Rect | null)[], viewport: [number, number]): [number, number] | null {
  const box = unionRect(rects);
  if (!box) return null;
  const point: [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return inViewport(point, viewport) ? point : null;
}

/**
 * A path from `from` (on the trigger) onto the content: first the nearest point just inside the
 * content's box, so the pointer goes straight across the edge it shares with the trigger the way a
 * person would, then the content's centre. Null when either point is outside the viewport.
 */
function pathOnto(from: [number, number], rects: (Rect | null)[], viewport: [number, number]): [number, number][] | null {
  const box = unionRect(rects);
  if (!box) return null;
  const inset = (low: number, high: number, value: number) => (high - low <= 4 ? (low + high) / 2 : Math.min(Math.max(value, low + 2), high - 2));
  const edge: [number, number] = [inset(box[0], box[2], from[0]), inset(box[1], box[3], from[1])];
  const centre: [number, number] = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  return inViewport(edge, viewport) && inViewport(centre, viewport) ? [edge, centre] : null;
}

async function viewportOf(page: Page): Promise<[number, number]> {
  return page.evaluate(() => [innerWidth, innerHeight] as [number, number]);
}

async function scrollOf(page: Page): Promise<[number, number]> {
  return page.evaluate(() => [scrollX, scrollY] as [number, number]);
}

/**
 * Runs the probe from the page as it is. It never throws for a page that isn't put back: `restore`
 * says what is back, and observeHover turns anything that isn't into an error.
 */
export async function hoverProbe(page: Page, options: HoverOptions = {}): Promise<HoverRun> {
  const { maxPointer, maxTab, showWaitMs, holdMs, persistMs, hideWaitMs } = { ...HOVER_DEFAULTS, ...options };
  const baseline = await captureTree(page);
  const startFocus = await focusedBackendId(page);
  const startScroll = await scrollOf(page);
  const startViewport = await viewportOf(page);
  const fields = baseline.snapshot.order.filter((key) => baseline.snapshot.nodes[key]!.states.editable || ["checkbox", "radio"].includes(baseline.snapshot.nodes[key]!.role));
  const valuesBefore = await fieldValueFacts(page, baseline, fields);
  const results: HoverContentProbe[] = [];
  const opened = new Set<string>();
  let stored = 0;

  const rest = async () => {
    const [x, y] = await page.evaluate(REST_FN) as [number, number];
    await page.mouse.move(x, y);
  };
  /** Waits for every key in `keys` to stop showing, up to hideWaitMs. Returns the last tree. */
  const awaitGone = async (keys: string[]): Promise<CapturedTree> => {
    const started = Date.now();
    let tree = await captureTree(page);
    while (showing(tree.snapshot, keys) && Date.now() - started < hideWaitMs) {
      await sleep(100);
      tree = await captureTree(page);
    }
    return tree;
  };
  /**
   * Once the pointer or focus has left the element: "stayed" when the content still shows after
   * hideWaitMs, "returned" when it went and came back by itself within another hideWaitMs,
   * "changed" when it stayed gone but the page put something new in its place by itself in that time
   * (a banner on a timer: the samples can miss the content coming back, the watch can't), and "gone"
   * when it went and its place stayed as it was. Only "gone" lets the probe test whether the element
   * shows it. `watch` is the content's place, read while the content showed.
   */
  const withdrawn = async (content: string[], watch: Awaited<ReturnType<typeof placeWatch>>): Promise<"stayed" | "returned" | "changed" | "gone"> => {
    let away: "stayed" | "returned" | "gone" = "gone";
    if (showing((await awaitGone(content)).snapshot, content)) away = "stayed";
    else {
      await watch.start();
      const started = Date.now();
      while (away === "gone" && Date.now() - started < hideWaitMs) {
        await sleep(100);
        if (showing((await captureTree(page)).snapshot, content)) away = "returned";
      }
    }
    const changed = await watch.stop();
    return away === "gone" && changed ? "changed" : away;
  };
  const record = async (key: string, via: HoverContentProbe["via"], open: CapturedTree, content: string[], reproduced: boolean) => {
    for (const root of content) opened.add(root);
    const bounds = unionBounds(open.snapshot, content);
    const evidence: EvidenceRef[] = [];
    if (options.evidence) evidence.push(await options.evidence.putSnapshot(`${options.prefix ? `${options.prefix}-` : ""}hover-content-${(stored += 1)}.json`, open.snapshot));
    const probe: HoverContentProbe = {
      kind: "hover-content", key, via, content, bounds, coversOther: coversOther(open.snapshot, content, bounds), reproduced,
      persistent: null, hoverable: null, dismissible: null, waitedMs: persistMs, evidence,
    };
    results.push(probe);
    return probe;
  };
  /** Escape with the pointer and focus left in place: true when the content went and focus stayed. */
  const escape = async (content: string[]): Promise<boolean | null> => {
    const focusBefore = await focusedBackendId(page);
    await page.keyboard.press("Escape");
    await sleep(holdMs);
    const after = await captureTree(page);
    if ((await focusedBackendId(page)) !== focusBefore) return null; // focus moved: not dismissed in place
    return !showing(after.snapshot, content);
  };

  // The pointer pass. Each candidate starts from the pointer at rest.
  await rest();
  let current = await awaitGone([]);
  const candidates = pointerCandidates(baseline, maxPointer);
  let pointerTried = 0;
  for (const key of candidates) {
    const tree = current.backendIdForKey.has(key) ? current : baseline;
    const backendId = tree.backendIdForKey.get(key);
    if (backendId === undefined) continue;
    const cdp = await cdpSession(page);
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: backendId }).catch(() => undefined);
    const viewport = await viewportOf(page);
    const target = centreIn(await liveRects(page, tree, [key]), viewport);
    if (!target) continue;
    pointerTried += 1;
    await page.mouse.move(...target);
    await sleep(showWaitMs);
    const open = await captureTree(page);
    const content = newContent(current.snapshot, open.snapshot, key);
    // Did the hover show it? The pointer goes to rest, then back onto the element.
    let shown: CapturedTree | undefined;
    if (content.length > 0) {
      const watch = await placeWatch(page, open, content);
      await rest();
      const away = await withdrawn(content, watch);
      if (away === "stayed") await record(key, "pointer", open, content, false);
      if (away === "gone") {
        await page.mouse.move(...target);
        await sleep(showWaitMs);
        const again = await captureTree(page);
        if (showing(again.snapshot, content)) shown = again;
      }
    }
    if (shown) {
      const probe = await record(key, "pointer", shown, content, true);
      await sleep(persistMs);
      const later = await captureTree(page);
      probe.persistent = showing(later.snapshot, content);
      if (probe.persistent) {
        // Hoverable: move onto the content's box along a path, and stay there.
        const path = pathOnto(target, await liveRects(page, later, content), viewport);
        if (path) {
          for (const point of path) await page.mouse.move(...point, { steps: 10 });
          await sleep(holdMs);
          probe.hoverable = showing((await captureTree(page)).snapshot, content);
        }
        // Back onto the trigger, reopening the content if it went, then Escape.
        if (path) await page.mouse.move(...path[0]!, { steps: 10 });
        await page.mouse.move(...target, { steps: 10 });
        await sleep(showWaitMs);
        let again = await captureTree(page);
        if (!showing(again.snapshot, content)) {
          await rest();
          await awaitGone(content);
          await page.mouse.move(...target);
          await sleep(showWaitMs);
          again = await captureTree(page);
        }
        if (showing(again.snapshot, content)) probe.dismissible = await escape(content);
      }
    }
    await rest();
    current = await awaitGone(content);
  }

  // The focus pass: Tab from where focus is, each stop compared with the tree before it. Content
  // that appears is checked the way the pointer pass checks it: Tab moves focus on, the content must
  // go and stay gone, and Shift+Tab must bring it back. Content still showing once focus has moved
  // on is dropped, not kept unreproduced: Tab fires blur handlers, and an error a blur validator
  // shows stays. It is the page's own change, not something the probe must close again.
  let tabTried = 0;
  let previous = await captureTree(page);
  const stops = new Set<string>();
  for (let presses = 0; presses < maxTab; presses++) {
    await page.keyboard.press("Tab");
    await sleep(showWaitMs);
    const open = await captureTree(page);
    const key = open.snapshot.focusedKey;
    if (key === open.snapshot.rootKey || stops.has(key)) break; // focus left the page, or came round
    stops.add(key);
    tabTried += 1;
    const content = newContent(previous.snapshot, open.snapshot, key);
    previous = open;
    if (content.length === 0 || !baseline.snapshot.nodes[key]) continue;
    // Did focus show it? Tab moves focus on, then Shift+Tab brings it back.
    const watch = await placeWatch(page, open, content);
    await page.keyboard.press("Tab");
    const away = await withdrawn(content, watch);
    await page.keyboard.press("Shift+Tab");
    await sleep(showWaitMs);
    const shown = await captureTree(page);
    if (away !== "gone" || shown.snapshot.focusedKey !== key || !showing(shown.snapshot, content)) {
      previous = shown;
      continue;
    }
    const probe = await record(key, "focus", shown, content, true);
    await sleep(persistMs);
    probe.persistent = showing((await captureTree(page)).snapshot, content);
    if (probe.persistent) probe.dismissible = await escape(content);
    previous = await captureTree(page);
  }

  // Put the page back: pointer at rest, focus by Tab only, scroll as it was.
  await rest();
  const focusable = Object.values(baseline.snapshot.nodes).filter((node) => node.states.focusable).length;
  await returnFocus(page, startFocus, 2 * focusable + 10);
  await scrollTo(page, startScroll);
  const shownAtStart = new Set([...opened].filter((key) => visible(baseline.snapshot, key)));
  const final = await awaitGone([...opened].filter((key) => !shownAtStart.has(key)));
  const nowScroll = await scrollOf(page);
  const nowViewport = await viewportOf(page);
  const valuesAfter = await fieldValueFacts(page, final, fields);
  const restore: HoverRestore = {
    focus: (await focusedBackendId(page)) === startFocus,
    scroll: nowScroll[0] === startScroll[0] && nowScroll[1] === startScroll[1],
    viewport: nowViewport[0] === startViewport[0] && nowViewport[1] === startViewport[1],
    fields: [...valuesBefore].every(([key, before]) => valuesAfter.get(key)?.digest === before.digest),
    content: !showing(final.snapshot, [...opened].filter((key) => !shownAtStart.has(key))),
  };
  return { baseline, final, results, pointerTried, tabTried, restore };
}

/** The parts of the page a hover run couldn't put back, in words; empty when it is all back. */
export function notRestored(restore: HoverRestore): string[] {
  const words: Record<keyof HoverRestore, string> = { focus: "focus", scroll: "the scroll position", viewport: "the viewport", fields: "the fields' values", content: "content it opened, which is still showing" };
  return (Object.keys(words) as (keyof HoverRestore)[]).filter((part) => !restore[part]).map((part) => words[part]);
}

/**
 * Runs the hover probe as one step. Its observation's view is the page as the probe found it: the
 * content that appeared is only in the probe results and their evidence, so no check that reads the
 * view (and no model check) is fed what the probe opened. Throws when the page isn't put back.
 */
export async function observeHover(page: Page, context: ObserveContext, options: Omit<HoverOptions, "evidence" | "prefix"> = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const run = await hoverProbe(page, { ...options, evidence: context.evidence, prefix: `${context.flowId}-${stepId}` });
  const left = notRestored(run.restore);
  if (left.length > 0) throw new Error(`the hover probe couldn't put the page back: ${left.join(", ")}`);
  const evidence = [await context.evidence.putSnapshot(`${context.flowId}-${stepId}-after.json`, run.baseline.snapshot)];
  const intent = `move the pointer onto ${run.pointerTried} element(s) and Tab through ${run.tabTried} stop(s), testing the content that appears`;
  return { observation: stepObservation(context, stepId, intent, { after: run.baseline.snapshot, probes: run.results, evidence }), tree: run.final };
}
