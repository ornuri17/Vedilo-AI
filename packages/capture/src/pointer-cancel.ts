// The pointer-cancel probe (decision #196, 2.5.2 Pointer Cancellation; wave 2 card 7 of #70). On each
// target, at most 10, it moves focus onto the target by Tab (so what focus shows is already
// there), rests the real pointer on it and captures the page, presses the button down and
// captures: did the press do something before release? Then it moves the pointer off the target,
// to a point where nothing interactive is under it, releases the button there, moves it once more
// (so the page sees it leave after a link's drag) and captures again: is the page as it was before
// the pointer came, or is what the press did still done?
//
// A press whose change stayed is checked against the page itself. The page is put back, and the
// same hover and moves are made with no press (the control), at the page age of the press, held
// longer: what they change, hover menus and tooltips on their own delays or content a page timer
// shows after load, isn't the press's. Then the press is made a second time, after the control and
// so at another page age, and has to change something outside the control's places again.
//
// The targets: the step's target when it is a control the pointer activates (a button, link,
// checkbox, tab, menu item, option, or an element with a click or pointer handler), else the ones
// inside it, in document order. Fields, selects, list boxes and sliders aren't targets: the pointer
// sets them rather than activating them. Targets the executor's guards tag as paying or deleting
// (`skip`, from executor/src/consequence.ts) are never pressed.
//
// What counts as a change: the tree (by semantic key, never focus, and only the nodes that didn't
// change by themselves in a wait with no input), a new URL or document, a popup, a submit (the
// change-of-context watch, context.ts). The wait comes once the page is `settleMs` old, at the
// start and after each reload, so what a page shows on a timer after load is in the page compared.
// A press whose change stayed puts the page back by loading the URL it started on again; a page
// reached by a post, or with state from earlier steps, may not come back that way, so each reload's
// tree, settled as at the start, is checked against the baseline (with up to `backMs` for what a
// timer shows or hides later, a toast). At the end the pointer goes to rest, focus goes back by Tab
// and the scroll position is restored, and the page is checked: URL, focus, scroll and every field's
// value (a digest, never the value). A page that isn't back is an error, which the executor records
// as a TestFailure (environment_error).
//
// Input is trusted only: page.mouse, and page.keyboard (Tab) to move focus. Page functions only read.

import type { Page } from "playwright";
import type { A11ySnapshot, EvidenceRef, PointerCancelProbe, PointerCancelSkip, PointerCancelSkipReason, PointerCancelTarget, PointerChange } from "@ally-ai/shared";
import { callOn, cdpSession } from "./cdp.ts";
import { CONTEXT_TIMING, sleep, watchContext, type RawContextChange } from "./context.ts";
import { diffSnapshots } from "./diff.ts";
import type { EvidenceStore } from "./evidence.ts";
import { focusByKeyboard, focusedBackendId, returnFocus } from "./focus.ts";
import { layoutItem } from "./layout.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { fieldValueFacts, scrollTo } from "./probes.ts";
import { targetRefFor } from "./resolve.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { isWithin, visible } from "./tree.ts";

export interface PointerCancelOptions {
  /** Targets pressed, at most. */
  maxTargets?: number;
  /** Keys never pressed: the controls the executor's guards tag as paying or deleting. */
  skip?: readonly string[];
  /** How long the pointer rests on a target before the press. */
  hoverMs?: number;
  /** How long the page gets to respond to the press, and to the release. */
  waitMs?: number;
  /** The wait with no input before the first press and after each reload, which tells what the page changes by itself. */
  quietMs?: number;
  /** How old the page is, at least, before that wait: what a page shows on a timer after load is there by then. */
  settleMs?: number;
  /** How long, at most, the control waits to reach the page age at which the press it checks was made. */
  alignMs?: number;
  /** How long the final check waits, at most, for the tree to come back from what the page changes by itself after a load. */
  backMs?: number;
  /** Where the snapshots after a press that changed something go; none are stored without it. */
  evidence?: EvidenceStore;
  /** Prefix of the evidence file names. */
  prefix?: string;
}

export const POINTER_CANCEL_DEFAULTS = { maxTargets: 10, hoverMs: 100, waitMs: CONTEXT_TIMING.dwellMs, quietMs: 500, settleMs: 2000, alignMs: 5000, backMs: 3000 } as const;

/** What the probe did, and the trees it read. */
export interface PointerCancelRun {
  /** The tree as the probe found it, after the quiet wait. */
  baseline: CapturedTree;
  /** The tree once the page was put back. */
  final: CapturedTree;
  result: Omit<PointerCancelProbe, "evidence">;
  evidence: EvidenceRef[];
  /** The parts of the page not put back, in words; empty when it is all back. */
  notBack: string[];
}

/** Roles of controls the pointer activates. */
const ACTIVATED_ROLES = new Set([
  "button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem",
]);
/** Roles of controls the pointer sets, edits or scrolls: never targets, even with a handler of their own. */
const SET_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "slider", "spinbutton", "scrollbar"]);
const CHANGE_ORDER: PointerChange[] = ["content", "url", "new-document", "new-page", "submitted"];

/** Whether the pointer activates `key`: an activated role, or a click or pointer handler, and never a control it sets. */
function activated(snapshot: A11ySnapshot, key: string): boolean {
  const node = snapshot.nodes[key]!;
  if (SET_ROLES.has(node.role) || node.dom?.tag === "option" || node.dom?.tag === "select" || node.dom?.tag === "textarea") return false;
  return ACTIVATED_ROLES.has(node.role) || (node.dom?.clickSignals.length ?? 0) > 0;
}

/**
 * The targets for the step's target `key`, in document order: `key` itself when the pointer activates
 * it, else the controls inside it, leaving out any inside another one already taken (a handler on a
 * span inside a button). Only visible, enabled nodes. Pure.
 */
export function pointerTargets(snapshot: A11ySnapshot, key: string): string[] {
  const eligible = (candidate: string) => visible(snapshot, candidate) && !snapshot.nodes[candidate]!.states.disabled && activated(snapshot, candidate);
  if (!snapshot.nodes[key]) return [];
  if (eligible(key)) return [key];
  const out: string[] = [];
  for (const candidate of snapshot.order) {
    if (candidate === key || !isWithin(snapshot, candidate, key) || !eligible(candidate)) continue;
    if (out.some((taken) => isWithin(snapshot, candidate, taken))) continue;
    out.push(candidate);
  }
  return out;
}

/**
 * Where the tree changed from `before` to `after`, focus aside: the node itself for a node that
 * changed and a live region, the parent for a node added or removed. Text that a page replaces (a
 * clock's) gets a new key each time, so its paragraph is where it changes. Pure.
 */
export function changePlaces(before: A11ySnapshot, after: A11ySnapshot): Set<string> {
  const diff = diffSnapshots(before, after);
  const places = new Set<string>();
  for (const key of diff.added) places.add(after.nodes[key]!.parent ?? key);
  for (const key of diff.removed) places.add(before.nodes[key]!.parent ?? key);
  for (const { key } of diff.changed) places.add(key);
  for (const { root } of diff.liveRegionChanges) places.add(root);
  return places;
}

/** The changes, in their fixed order: the tree's at `places` not in `noise` (unless a new document came), and the context watch's. Pure. */
export function changesOf(places: ReadonlySet<string>, noise: ReadonlySet<string>, context: RawContextChange | undefined): PointerChange[] {
  const found = new Set<PointerChange>();
  const newDocument = context?.url?.newDocument === true;
  if (!newDocument && [...places].some((place) => !noise.has(place))) found.add("content");
  if (context?.url) found.add(newDocument ? "new-document" : "url");
  if (context?.newPages) found.add("new-page");
  if (context?.submitted) found.add("submitted");
  return CHANGE_ORDER.filter((change) => found.has(change));
}

/**
 * Every place where the tree changed over a run of captures: between each one and the first, and
 * between each one and the next. A menu that opens and closes again in the run is in it. Pure.
 */
export function placesOver(trees: readonly A11ySnapshot[]): Set<string> {
  const places = new Set<string>();
  for (let index = 1; index < trees.length; index++) {
    for (const place of changePlaces(trees[0]!, trees[index]!)) places.add(place);
    for (const place of changePlaces(trees[index - 1]!, trees[index]!)) places.add(place);
  }
  return places;
}

/**
 * What the tree shows at `place`: the place and the nodes under it, each with its key, role, name,
 * description, text, value, states (focus aside) and relations, in order. The subtree of any other
 * place in `mask` is a marker, so each place is compared on its own content. "absent" when the
 * place isn't in the tree. Pure.
 */
export function placeState(snapshot: A11ySnapshot, place: string, mask: ReadonlySet<string>): string {
  if (!snapshot.nodes[place]) return "absent";
  const read = (key: string): unknown => {
    const node = snapshot.nodes[key];
    if (!node) return null;
    if (key !== place && mask.has(key)) return ["masked", key];
    const { focused: _focused, ...states } = node.states;
    const relations = (["describedBy", "errorMessage", "labelledBy"] as const).map((kind) => node.relations[kind].map((target) => target.key ?? target.text ?? ""));
    return [key, node.role, node.name, node.description, node.text ?? null, node.value ?? null, states, relations, node.children.map(read)];
  };
  return JSON.stringify(read(place));
}

/**
 * Whether the press left `place` in `tree` as one of the control's trees `seen` shows it with no
 * press: then the press didn't make that state, whether the control saw it come or the page was
 * already in it when the control began. Pure.
 */
export function shownAlone(place: string, tree: A11ySnapshot, seen: readonly A11ySnapshot[], mask: ReadonlySet<string>): boolean {
  const state = placeState(tree, place, mask);
  return seen.some((other) => placeState(other, place, mask) === state);
}

// The viewport's corners and edge middles, as a page function's expression over `w` and `h`: where a
// pointer at rest, or released off a target, is tried first.
const EDGE_POINTS = "[[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3], [Math.floor(w / 2), h - 3], [w - 3, Math.floor(h / 2)], [2, Math.floor(h / 2)], [Math.floor(w / 2), 2]]";
// What the pointer may not be released on: every control, by tag, attribute and role (the activated and set roles, and grid cells).
const CONTROL_SELECTOR = [
  "a[href]", "button", "input", "select", "textarea", "label", "summary", "option", "iframe", "[tabindex]", "[contenteditable]", "[draggable=true]",
  "[onclick]", "[onmousedown]", "[onmouseup]", "[onpointerdown]", "[onpointerup]",
  ...[...ACTIVATED_ROLES, ...SET_ROLES, "gridcell"].map((role) => `[role="${role}"]`),
].join(",");

// On the target: a point on it that is on top, the centre first, then points around it; and a point
// off it, where nothing interactive is under the pointer (the page itself, or plain content around
// the target), the viewport's corners and edges first, then points just outside the target's box.
// Reads only. Returns [on, off], each [x, y] or null.
const POINTS_FN = `function () {
  const target = this;
  const w = innerWidth, h = innerHeight;
  const r = target.getBoundingClientRect();
  const hitOn = (x, y) => { const hit = document.elementFromPoint(x, y); return Boolean(hit) && (hit === target || target.contains(hit)); };
  const left = Math.max(r.left, 0), right = Math.min(r.right, w), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, h);
  let on = null;
  if (right - left >= 1 && bottom - top >= 1) {
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75]]) {
      const x = left + (right - left) * fx, y = top + (bottom - top) * fy;
      if (hitOn(x, y)) { on = [x, y]; break; }
    }
  }
  const controls = ${JSON.stringify(CONTROL_SELECTOR)};
  const free = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === target || target.contains(hit)) return false;
    if (hit === document.documentElement || hit === document.body) return true;
    return !hit.closest(controls) && !hit.isContentEditable;
  };
  const points = [...${EDGE_POINTS},
    [r.left + r.width / 2, r.top - 24], [r.left + r.width / 2, r.bottom + 24], [r.left - 24, r.top + r.height / 2], [r.right + 24, r.top + r.height / 2]];
  const off = points.find(([x, y]) => free(x, y)) || null;
  return [on, off];
}`;

// A point where nothing interactive is under the pointer, for resting it: one of POINTS_FN's edge points with only the page under it.
const REST_FN = `(() => {
  const w = innerWidth, h = innerHeight;
  for (const [x, y] of ${EDGE_POINTS}) {
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === document.documentElement || hit === document.body) return [x, y];
  }
  return [2, 2];
})()`;

// Where to scroll for the element's top to be a third of the way down the viewport. Reads only.
const THIRD_FN = `function () { const r = this.getBoundingClientRect(); return [scrollX, Math.max(0, scrollY + r.top - innerHeight / 3)]; }`;

// Whether the point is still on the target: hovering may have opened something over it. Reads only.
const STILL_ON_FN = (x: number, y: number) => `function () { const hit = document.elementFromPoint(${x}, ${y}); return Boolean(hit) && (hit === this || this.contains(hit)); }`;

type Point = [number, number];

/** How many times the control waits `waitMs` with the pointer off the target, capturing after each. */
const CONTROL_OFF_WAITS = 3;

/** One press, as read: where the tree changed on the press and after the release, and what the context watch saw. */
interface Press {
  /** The page's age, in ms, when the pointer came onto the target. */
  age: number;
  onPlaces: Set<string>;
  onContext: RawContextChange | undefined;
  releasePlaces: Set<string>;
  releaseContext: RawContextChange | undefined;
  pressed: CapturedTree;
  released: CapturedTree;
  /**
   * When the release left something changed: the tree once the pointer has been off the target as
   * long as the control stays off it, and where it differs from the start.
   */
  late?: { tree: CapturedTree; places: Set<string> };
}

/** What the same hover and moves changed with no press: the tree's places and the context's changes. */
interface Control {
  places: Set<string>;
  /** The trees with the pointer on the target, after its start (pointer off) and with it. */
  on: A11ySnapshot[];
  /** The trees with the pointer off it again, after its start and with it. */
  off: A11ySnapshot[];
  context: PointerChange[];
}

const scrollOf = (page: Page) => page.evaluate(() => [scrollX, scrollY] as Point);
const ageOf = (page: Page) => page.evaluate(() => performance.now());

/**
 * Runs the probe on the step's target `key`, from the page as it is. It never throws for a page that
 * isn't put back: `notBack` says what isn't, and observePointerCancel turns that into an error.
 */
export async function pointerCancelProbe(page: Page, key: string, tree?: CapturedTree, options: PointerCancelOptions = {}): Promise<PointerCancelRun> {
  const { maxTargets, hoverMs, waitMs, quietMs, settleMs, alignMs, backMs } = { ...POINTER_CANCEL_DEFAULTS, ...options };
  const skip = new Set(options.skip ?? []);
  const noise = new Set<string>();
  const rest = async () => {
    const [x, y] = (await page.evaluate(REST_FN)) as Point;
    await page.mouse.move(x, y);
  };
  /**
   * The pointer at rest, the page at least `settleMs` old, then a wait with no input: the places it
   * changes in that wait are noise, left out of every comparison from then on.
   */
  const settle = async () => {
    await rest();
    const young = settleMs - (await ageOf(page));
    if (young > 0) await sleep(young);
    const before = await captureTree(page);
    const quiet = await watchContext(page);
    let alone: RawContextChange | undefined;
    try {
      const mark = await quiet.mark();
      await sleep(quietMs);
      alone = await quiet.since(mark, null, false);
    } finally {
      await quiet.stop();
    }
    const after = await captureTree(page);
    const places = changePlaces(before.snapshot, after.snapshot);
    for (const place of places) noise.add(place);
    return { after, places, alone };
  };

  // The page at rest, and what it changes by itself in a wait with no input.
  const { after: baseline, places: changedFirst, alone } = await settle();
  const contextAlone = Boolean(alone && (alone.url || alone.newPages || alone.submitted));
  const startUrl = page.url();
  const startScroll = await scrollOf(page);
  const startFocus = baseline.snapshot.focusedKey;
  const fields = baseline.snapshot.order.filter((candidate) => baseline.snapshot.nodes[candidate]!.states.editable || ["checkbox", "radio"].includes(baseline.snapshot.nodes[candidate]!.role));
  const valuesBefore = await fieldValueFacts(page, baseline, fields);

  const view = baseline.snapshot.nodes[key] ? baseline.snapshot : (tree?.snapshot ?? baseline.snapshot);
  const all = pointerTargets(view, key);
  const skipped: PointerCancelSkip[] = all.filter((candidate) => skip.has(candidate)).map((candidate) => ({ ...layoutItem(view, candidate), reason: "consequence" }));
  const chosen = all.filter((candidate) => !skip.has(candidate));
  const pressing = chosen.slice(0, maxTargets);
  const targets: PointerCancelTarget[] = [];
  const evidence: EvidenceRef[] = [];
  let current = baseline;
  let stored = 0;
  let reloadedNotBack = false;

  /** Whether the tree is the baseline's, the noise aside. */
  const contentBack = (now: CapturedTree) => [...changePlaces(baseline.snapshot, now.snapshot)].every((place) => noise.has(place));
  /**
   * Loads the start URL again, the one way back from a change that stayed, and lets it settle as at
   * the start, so it is compared with the baseline at the same page age. Content a timer shows or
   * hides later than that (a toast) gets up to `backMs` to match.
   */
  const putBack = async (): Promise<boolean> => {
    await page.goto(startUrl, { waitUntil: "load" }).catch(() => undefined);
    current = (await settle()).after;
    for (const until = Date.now() + backMs; !contentBack(current) && Date.now() < until;) {
      await sleep(waitMs);
      current = await captureTree(page);
    }
    if (contentBack(current)) return true;
    reloadedNotBack = true;
    return false;
  };
  /** Moves the pointer from on the target to `off`, as a press does. */
  const leave = async (off: Point) => {
    await page.mouse.move(...off, { steps: 5 });
  };
  /** Moves it once more by a pixel: after a link's drag the page sees the pointer leave only on the next move. */
  const nudge = async (off: Point) => {
    await page.mouse.move(off[0] + 1, off[1] + 1);
  };
  /** One press on `on`, released at `off`, against the page at rest (`start`). Null when the point isn't on the target once hovered. */
  const press = async (targetKey: string, on: Point, off: Point, start: CapturedTree): Promise<Press | null> => {
    const age = await ageOf(page);
    await page.mouse.move(...on);
    await sleep(hoverMs);
    const hovered = await captureTree(page);
    const backendId = hovered.backendIdForKey.get(targetKey);
    const cdp = await cdpSession(page);
    if (backendId === undefined || (await callOn<boolean>(cdp, backendId, STILL_ON_FN(...on))) !== true) return null;
    const watch = await watchContext(page);
    try {
      const mark = await watch.mark();
      await page.mouse.down();
      await sleep(waitMs);
      const pressed = await captureTree(page);
      const onContext = await watch.since(mark, null, false);
      await leave(off);
      await page.mouse.up();
      await nudge(off);
      await sleep(waitMs);
      const released = await captureTree(page);
      const releaseContext = await watch.since(mark, null, false);
      const releasePlaces = changePlaces(start.snapshot, released.snapshot);
      let late: Press["late"];
      if (changesOf(releasePlaces, noise, releaseContext).length > 0) {
        await sleep((CONTROL_OFF_WAITS - 1) * waitMs);
        const tree = await captureTree(page);
        late = { tree, places: changePlaces(start.snapshot, tree.snapshot) };
      }
      return { age, onPlaces: changePlaces(hovered.snapshot, pressed.snapshot), onContext, releasePlaces, releaseContext, pressed, released, ...(late ? { late } : {}) };
    } finally {
      await watch.stop();
    }
  };
  /**
   * The control for a press made at page age `age`: the same hover and moves with no press, from the
   * same page age when the page gets there within `alignMs`. It stays on the target for the press's
   * whole window and longer, and waits as long off it, capturing as it goes, so a hover menu that
   * opens or closes on its own delay, or content a timer shows, is seen whichever capture it falls in.
   */
  const control = async (on: Point, off: Point, age: number): Promise<Control> => {
    const lead = age - (await ageOf(page));
    if (lead > 0 && lead <= alignMs) await sleep(lead);
    const start = (await captureTree(page)).snapshot;
    const onTrees = [start];
    const offTrees = [start];
    const watch = await watchContext(page);
    try {
      const mark = await watch.mark();
      await page.mouse.move(...on);
      await sleep(hoverMs);
      onTrees.push((await captureTree(page)).snapshot);
      for (let wait = 0; wait < 2; wait++) {
        await sleep(waitMs);
        onTrees.push((await captureTree(page)).snapshot);
      }
      await leave(off);
      await nudge(off);
      offTrees.push((await captureTree(page)).snapshot);
      for (let wait = 0; wait < CONTROL_OFF_WAITS; wait++) {
        await sleep(waitMs);
        offTrees.push((await captureTree(page)).snapshot);
      }
      return {
        places: placesOver([...onTrees, ...offTrees.slice(1)]),
        on: onTrees,
        off: offTrees,
        context: changesOf(new Set(), new Set(), await watch.since(mark, null, false)),
      };
    } finally {
      await watch.stop();
    }
  };
  /**
   * What a press changed, leaving out the noise and what its control showed with no press. A place is
   * left out of the press only when the press left it as one of the control's trees with the pointer
   * on the target shows it. It is left out of the release only when the release
   * left it as one of the control's trees with the pointer off shows it, and, once the pointer has been
   * off as long as in the control, as the control's last tree shows it. So a press that writes into a
   * hover hint's place something the hover never shows still counts, and so does a menu that the
   * press pins open where the hover's closes after a delay.
   */
  const changes = (run: Press, without?: Control) => {
    const keep = (found: PointerChange[]) => found.filter((change) => !without?.context.includes(change));
    if (!without) return { onPress: changesOf(run.onPlaces, noise, run.onContext), afterRelease: changesOf(run.releasePlaces, noise, run.releaseContext) };
    const mask = new Set([...noise, ...without.places, ...run.onPlaces, ...run.releasePlaces, ...(run.late?.places ?? [])]);
    const last = without.off.at(-1)!;
    const pressedPlaces = [...run.onPlaces].filter((place) => !shownAlone(place, run.pressed.snapshot, without.on, mask));
    const releasedPlaces = [...run.releasePlaces].filter((place) =>
      !(run.late && shownAlone(place, run.released.snapshot, without.off, mask) && shownAlone(place, run.late.tree.snapshot, [last], mask)));
    return {
      onPress: keep(changesOf(new Set(pressedPlaces), noise, run.onContext)),
      afterRelease: keep(changesOf(new Set(releasedPlaces), noise, run.releaseContext)),
    };
  };
  /**
   * Gets `targetKey` ready to press on the page as it is now: focus on it by Tab when Tab reaches it,
   * so that what focus shows (a tooltip) is in the page the press is compared with, then where to
   * press it and where to release it. When nothing of it is on top where it scrolled to (a sticky
   * banner over it), it is scrolled to a third of the way down the viewport and looked at again.
   */
  const ready = async (targetKey: string): Promise<{ on: Point; off: Point; start: CapturedTree } | PointerCancelSkipReason> => {
    if (!current.backendIdForKey.has(targetKey)) return "gone";
    await focusByKeyboard(page, targetKey, current);
    current = await captureTree(page);
    const backendId = current.backendIdForKey.get(targetKey);
    if (backendId === undefined) return "gone";
    const cdp = await cdpSession(page);
    await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: backendId }).catch(() => undefined);
    let points = await callOn<[Point | null, Point | null]>(cdp, backendId, POINTS_FN);
    if (points && !points[0]) {
      const third = await callOn<Point>(cdp, backendId, THIRD_FN);
      if (third) await scrollTo(page, third);
      points = await callOn<[Point | null, Point | null]>(cdp, backendId, POINTS_FN);
    }
    if (!points) return "gone";
    const [on, off] = points;
    if (!on) return "no-point";
    if (!off) return "no-rest-point";
    return { on, off, start: await captureTree(page) };
  };
  const kept = (found: { onPress: PointerChange[]; afterRelease: PointerChange[] }) => found.onPress.length > 0 && found.afterRelease.length > 0;

  for (const targetKey of pressing) {
    const item = layoutItem(view, targetKey);
    if (!baseline.backendIdForKey.has(targetKey) && (baseline.frames ?? []).some((frame) => isWithin(view, targetKey, frame.rootKey))) {
      skipped.push({ ...item, reason: "frame" });
      continue;
    }
    const prepared = await ready(targetKey);
    const once = typeof prepared === "string" ? prepared : ((await press(targetKey, prepared.on, prepared.off, prepared.start)) ?? "no-point");
    if (typeof once === "string") {
      skipped.push({ ...item, reason: once });
      await rest();
      continue;
    }
    let found = changes(once);
    let repeated: boolean | undefined;
    if (found.afterRelease.length > 0) {
      // The control, from the page put back at the press's page age, then the press again, at a later one.
      // A page the reload didn't bring back may still show what the press did, so nothing on it can clear the press.
      const back = await putBack();
      const again = back ? await ready(targetKey) : "gone";
      const alone = typeof again === "string" ? null : await control(again.on, again.off, once.age);
      if (alone) found = changes(once, alone);
      if (!alone) {
        repeated = false;
      } else if (kept(found)) {
        const next = await ready(targetKey);
        const second = typeof next === "string" ? null : await press(targetKey, next.on, next.off, next.start);
        const secondFound = second ? changes(second, alone) : null;
        repeated = Boolean(secondFound && kept(secondFound));
        if (secondFound && secondFound.afterRelease.length > 0) await putBack();
      }
    }
    const refs: EvidenceRef[] = [];
    if (options.evidence && found.onPress.length > 0) {
      stored += 1;
      const name = `${options.prefix ? `${options.prefix}-` : ""}pointer-cancel-${stored}`;
      refs.push(await options.evidence.putSnapshot(`${name}-pressed.json`, once.pressed.snapshot));
      refs.push(await options.evidence.putSnapshot(`${name}-released.json`, once.released.snapshot));
    }
    evidence.push(...refs);
    targets.push({ ...item, ...found, ...(repeated === undefined ? {} : { repeated }), evidence: refs });
    await rest();
    current = await captureTree(page);
  }

  // Put the page back: pointer at rest, focus by Tab only, scroll as it was. Then check it.
  await rest();
  current = await captureTree(page);
  const focusable = Object.values(current.snapshot.nodes).filter((node) => node.states.focusable).length;
  const focusTo = startFocus === baseline.snapshot.rootKey ? null : (current.backendIdForKey.get(startFocus) ?? -1);
  if (focusTo !== -1) await returnFocus(page, focusTo, 2 * focusable + 10);
  await scrollTo(page, startScroll);
  const final = await captureTree(page);
  const nowScroll = await scrollOf(page);
  const valuesAfter = await fieldValueFacts(page, final, fields);
  const notBack: string[] = [];
  if (page.url() !== startUrl) notBack.push("the URL");
  // The tree is checked where a press could leave it changed: each press against the page it started
  // from, and each reload against the baseline. Here, the page's own timeline since the start would read as not back.
  if (reloadedNotBack) notBack.push("the page's content");
  if (focusTo === -1 || (await focusedBackendId(page)) !== focusTo) notBack.push("focus");
  if (nowScroll[0] !== startScroll[0] || nowScroll[1] !== startScroll[1]) notBack.push("the scroll position");
  if (![...valuesBefore].every(([field, before]) => valuesAfter.get(field)?.digest === before.digest)) notBack.push("the fields' values");

  const result: Omit<PointerCancelProbe, "evidence"> = {
    kind: "pointer-cancel",
    key,
    targets,
    skipped,
    notTried: chosen.length - pressing.length,
    changedAlone: { nodes: changedFirst.size, context: contextAlone },
  };
  return { baseline, final, result, evidence, notBack };
}

/**
 * Runs the pointer-cancel probe as one step on the step's target `key`. Its observation's view is the
 * page as the probe found it: what a press showed is only in the probe result's evidence. Throws when
 * the page isn't put back.
 */
export async function observePointerCancel(page: Page, context: ObserveContext, key: string, tree: CapturedTree, options: Omit<PointerCancelOptions, "evidence" | "prefix"> = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const run = await pointerCancelProbe(page, key, tree, { ...options, evidence: context.evidence, prefix: `${context.flowId}-${stepId}` });
  if (run.notBack.length > 0) throw new Error(`the pointer-cancel probe couldn't put the page back: ${run.notBack.join(", ")}`);
  const evidence = [await context.evidence.putSnapshot(`${context.flowId}-${stepId}-after.json`, run.baseline.snapshot), ...run.evidence];
  const probe: PointerCancelProbe = { ...run.result, evidence: run.evidence };
  const intent = `press the pointer down on ${run.result.targets.length} target(s), then move it off and release it`;
  const target = run.baseline.snapshot.nodes[key] ? targetRefFor(run.baseline.snapshot, key) : undefined;
  return { observation: stepObservation(context, stepId, intent, { after: run.baseline.snapshot, probes: [probe], evidence }, { type: "pointer" }, target), tree: run.final };
}
