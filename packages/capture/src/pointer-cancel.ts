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
// so at another page age, and has to change something outside the control's places again. The
// press and its control time their captures from what the page itself saw, the pointer's enter
// and leave in a log on the target, not from the probe's own moves (decision #262).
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
import type { A11ySnapshot, EvidenceRef, PointerCancelProbe, PointerCancelSkip, PointerCancelSkipReason, PointerCancelTarget, PointerChange } from "@vedilo/shared";
import { callOn, cdpSession, release, resolveNodes } from "./cdp.ts";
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
  /**
   * How long the pointer has been off the target, at least, when a release that changed something is
   * read again: longer than a hover menu's close delay, so that a menu the press pinned open is told
   * apart from one the hover still shows.
   */
  lateMs?: number;
  /** Where the snapshots after a press that changed something go; none are stored without it. */
  evidence?: EvidenceStore;
  /** Prefix of the evidence file names. */
  prefix?: string;
}

export const POINTER_CANCEL_DEFAULTS = { maxTargets: 10, hoverMs: 100, waitMs: CONTEXT_TIMING.dwellMs, quietMs: 500, settleMs: 2000, alignMs: 5000, backMs: 3000, lateMs: 2500 } as const;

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
  if (context?.submitted || context?.submitHandled) found.add("submitted");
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

/** When a tree was read: page time, in ms, from the leave the page saw to the start of the read and to its end. */
export type ReadWindow = [number, number];
/** One read of the tree with the pointer off the target, and when it was made; no window when the page's log couldn't tell. */
export interface OffRead<T = A11ySnapshot> {
  tree: T;
  window: ReadWindow | null;
}

/**
 * The control's trees that show the page as it was at a press's read `at` (decision #262): from the
 * last read that ended before `at` started to the first one that started after it ended, with
 * TIMER_SLACK_MS to spare on each side. When no read ended that early (a slow first read after the
 * leave), the reads start from `before`, the control's last tree read with the pointer still on the
 * target, so wholly before the leave. A hover's timers are at the same point at the same time after
 * the leave, so the state the hover alone showed at the press's read is among these trees, however
 * long each read took. Without `at`, the last read; a read with no window is never taken as before
 * or after `at`, and with none after it the reads go on to the last. Pure.
 */
export function readsAround<T>(reads: readonly OffRead<T>[], at: ReadWindow | null, before?: T): T[] {
  if (!at) return reads.length > 0 ? [reads.at(-1)!.tree] : before ? [before] : [];
  let first = -1;
  reads.forEach(({ window }, index) => {
    if (window && window[1] <= at[0] - TIMER_SLACK_MS) first = index;
  });
  const after = reads.findIndex(({ window }, index) => index > first && window !== null && window[0] >= at[1] + TIMER_SLACK_MS);
  const around = reads.slice(Math.max(first, 0), after === -1 ? reads.length : after + 1).map(({ tree }) => tree);
  return first === -1 && before !== undefined ? [before, ...around] : around;
}

/**
 * By when, in page time since the leave, the control's state had stopped changing: the end of the
 * first read of the last run of equal states (the change came before that read ended, however long it
 * took), 0 when every read is still `before`'s state, and null when that read has no time. Pure.
 */
export function settledAt<T>(reads: readonly OffRead<T>[], before?: T): number | null {
  if (reads.length === 0) return null;
  let first = reads.length - 1;
  while (first > 0 && reads[first - 1]!.tree === reads[first]!.tree) first -= 1;
  if (first === 0 && before !== undefined && before === reads[0]!.tree) return 0;
  return reads[first]!.window?.[1] ?? null;
}

/**
 * Whether the press's late state `late`, read at `at` after the leave, is the hover's own, from the
 * control's states `reads` after the leave and `before`, its last one with the pointer on the target
 * (decision #262). It is when it is the state the control settled in. When it isn't, it is the press's
 * once the control had settled before `at` started (a page timer in the press runs at most
 * TIMER_SLACK_MS later). Before that, it may be a state the hover still showed at `at`: then it
 * counts as the hover's only when the control's reads around `at` show it, and `recheckAfter` is
 * when the control had settled, so that a press read late after that tells the two apart. Pure.
 */
export function lateAlone<T>(late: T, at: ReadWindow | null, reads: readonly OffRead<T>[], before?: T): { alone: boolean; recheckAfter: number | null } {
  const last = reads.at(-1);
  if (!last) return { alone: false, recheckAfter: null };
  if (late === last.tree) return { alone: true, recheckAfter: null };
  if (!at) return { alone: false, recheckAfter: null };
  const settled = settledAt(reads, before);
  if (settled !== null && settled + TIMER_SLACK_MS <= at[0]) return { alone: false, recheckAfter: null };
  if (!readsAround(reads, at, before).includes(late)) return { alone: false, recheckAfter: null };
  return { alone: true, recheckAfter: settled };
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

/** How many times the control waits `waitMs` with the pointer off the target, capturing after each, before it reads on to the press's late capture. */
const CONTROL_OFF_WAITS = 3;
/** The gap between the control's reads off the target once past those waits. */
export const OFF_POLL_MS = 50;
/** How much a page timer started at the leave may fire earlier or later in one run than in the other, under load. */
export const TIMER_SLACK_MS = 100;
/** How many times the pointer is nudged, at most, until the page has seen it off the target. */
const NUDGES = 8;
/** How long the probe looks for a move in the page's log after making it, and how often. */
const ARRIVE_MS = 120;
const ARRIVE_POLL_MS = 20;
/** How many times the control runs again, at most, when it read the page off the target later after the leave than the press did. */
const CONTROL_RETRIES = 2;

// The page's own record of the pointer, kept on the target from before the pointer comes onto it
// until it is off (decision #262): each trusted move as [time, x, y], and the time of each trusted
// leave of the target, an element around it or one inside it, in the capture phase, before the
// page's own handlers. The log is held by the probe through a remote object: no global is set,
// nothing is dispatched and the page's handlers run as before.
const TRACK_FN = `function () {
  const target = this;
  const log = { moves: [], leaves: [] };
  const onMove = (event) => { if (event.isTrusted) log.moves.push([performance.now(), event.clientX, event.clientY]); };
  const onLeave = (event) => {
    const left = event.target;
    if (event.isTrusted && left && typeof left.contains === "function" && (left === target || left.contains(target) || target.contains(left))) log.leaves.push(performance.now());
  };
  const types = [["mousemove", onMove], ["pointermove", onMove], ["mouseleave", onLeave], ["pointerleave", onLeave]];
  for (const [type, listener] of types) window.addEventListener(type, listener, true);
  log.stop = () => { for (const [type, listener] of types) window.removeEventListener(type, listener, true); };
  return log;
}`;
const TRACK_COUNTS = "function () { return [this.moves.length, this.leaves.length]; }";
// The first move since `from` the page got at one of `points` (within a pixel and a half), and the
// last leave since `from` up to it: [arrived, left or null], or null when no move reached them.
const TRACK_SEEN = `function (from, points) {
  const near = (move) => points.some(([x, y]) => Math.abs(move[1] - x) <= 1.5 && Math.abs(move[2] - y) <= 1.5);
  const move = this.moves.slice(from[0]).find(near);
  if (!move) return null;
  const left = this.leaves.slice(from[1]).filter((time) => time <= move[0]);
  return [move[0], left.length > 0 ? Math.max(...left) : null];
}`;

/** The page's record of the pointer on one target. Every read is null once the document is gone (a press that navigated). */
interface PointerTrack {
  counts(): Promise<[number, number] | null>;
  /** [arrived, left or null] as TRACK_SEEN, null when not seen yet, "gone" when the log is. */
  seen(from: [number, number], points: Point[]): Promise<[number, number | null] | null | "gone">;
  stop(): Promise<void>;
}

/** Starts the page's record of the pointer on the node `backendId`; null when it can't be started. */
async function trackPointer(page: Page, backendId: number | undefined): Promise<PointerTrack | null> {
  if (backendId === undefined) return null;
  const cdp = await cdpSession(page);
  const group = `vedilo-track-${Math.random().toString(36).slice(2)}`;
  try {
    const [target] = await resolveNodes(cdp, [backendId], group);
    if (!target) throw new Error("gone");
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: TRACK_FN, objectId: target, objectGroup: group });
    if (exceptionDetails || !result.objectId) throw new Error("not started");
    const log = result.objectId;
    const call = async <T>(fn: string, args: unknown[] = []): Promise<T> => {
      const { result: value, exceptionDetails: failed } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: fn, objectId: log, arguments: args.map((arg) => ({ value: arg })), returnByValue: true });
      if (failed) throw new Error(failed.text);
      return value.value as T;
    };
    return {
      counts: () => call<[number, number]>(TRACK_COUNTS).catch(() => null),
      seen: (from, points) => call<[number, number | null] | null>(TRACK_SEEN, [from, points]).catch(() => "gone" as const),
      stop: async () => {
        await call("function () { this.stop(); }").catch(() => undefined);
        await release(cdp, group);
      },
    };
  } catch {
    await release(cdp, group);
    return null;
  }
}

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
   * When the release left something changed: the tree once the pointer has been off the target for
   * `lateMs`, where it differs from the start, and when it was read.
   */
  late?: { tree: CapturedTree; places: Set<string>; window: ReadWindow | null };
  /** Page time, in ms, from the page seeing the pointer come onto the target to the move off; null when the page's log couldn't tell. */
  onFor: number | null;
  /** When the capture after the release was read, in page time since the page saw the pointer leave; null when not known. */
  releasedRead: ReadWindow | null;
}

/** What the same hover and moves changed with no press: the tree's places and the context's changes. */
interface Control {
  places: Set<string>;
  /** The trees with the pointer on the target, after its start (pointer off) and with it. */
  on: A11ySnapshot[];
  /** The trees with the pointer off it again, after its start and with it. */
  off: A11ySnapshot[];
  /** The reads after the leave, in order, each with when it was made. */
  offReads: OffRead[];
  context: PointerChange[];
  /** Page time from the page seeing the pointer leave to the control's first capture off the target; null when not known. */
  offFrom: number | null;
}

const scrollOf = (page: Page) => page.evaluate(() => [scrollX, scrollY] as Point);
const ageOf = (page: Page) => page.evaluate(() => performance.now());

/**
 * Runs the probe on the step's target `key`, from the page as it is. It never throws for a page that
 * isn't put back: `notBack` says what isn't, and observePointerCancel turns that into an error.
 */
export async function pointerCancelProbe(page: Page, key: string, tree?: CapturedTree, options: PointerCancelOptions = {}): Promise<PointerCancelRun> {
  const { maxTargets, hoverMs, waitMs, quietMs, settleMs, alignMs, backMs, lateMs } = { ...POINTER_CANCEL_DEFAULTS, ...options };
  const skip = new Set(options.skip ?? []);
  /** How long after the leave the press's late read comes, at least. */
  const offHorizon = Math.max(lateMs, CONTROL_OFF_WAITS * waitMs);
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
  const contextAlone = Boolean(alone && (alone.url || alone.newPages || alone.submitted || alone.submitHandled));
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
  /**
   * Waits until the page's clock is `ms` past `from`, a time read from the page's own log; just `ms`
   * when that time isn't known or the page has a new document since (its clock started again).
   */
  const until = async (from: number | null, ms: number) => {
    const now = from === null ? null : await ageOf(page).catch(() => null);
    if (from === null || now === null || now < from) return sleep(ms);
    if (from + ms > now) await sleep(from + ms - now);
  };
  /** Page time since `from`, or null when it isn't known. */
  const since = async (from: number | null) => {
    const now = from === null ? null : await ageOf(page).catch(() => null);
    return from === null || now === null || now < from ? null : now - from;
  };
  /** Reads the tree, with when the read started and ended in page time since `from`; no window when that isn't known. */
  const readSince = async (from: number | null): Promise<{ tree: CapturedTree; window: ReadWindow | null }> => {
    const start = await since(from);
    const tree = await captureTree(page);
    const end = start === null ? null : await since(from);
    return { tree, window: start === null || end === null ? null : [start, end] };
  };
  /** Looks in the page's log, for up to ARRIVE_MS, for a move since `from` at one of `points`. */
  const arrived = async (log: PointerTrack, from: [number, number], points: Point[]) => {
    for (const deadline = Date.now() + ARRIVE_MS; ;) {
      const seen = await log.seen(from, points);
      if (seen !== null || Date.now() >= deadline) return seen;
      await sleep(ARRIVE_POLL_MS);
    }
  };
  /** Moves the pointer onto `on` and returns the page time at which the page got it there, null when the log can't tell. */
  const enter = async (log: PointerTrack | null, on: Point): Promise<number | null> => {
    const from = await log?.counts();
    await page.mouse.move(...on);
    const seen = log && from ? await arrived(log, from, [on]) : null;
    return Array.isArray(seen) ? seen[0] : null;
  };
  /**
   * Moves the pointer from on the target to `off` in one jump, as a press does, releasing the button
   * there when `up`, then once more by a pixel: after a link's drag the page may see the pointer leave
   * only on the next move. One jump, because a step between could land on another hover menu, where a
   * link's drag holds the pointer for the page until the drop while the control only crosses it. It
   * nudges again, between the two points, until the page's log shows a move at one of them, NUDGES
   * times at most. Returns the page time of the last leave the page saw before that move (the move's
   * own time when it saw none), or null when the log can't tell: then the probe times from its own
   * moves, as before.
   */
  const leave = async (log: PointerTrack | null, off: Point, up: boolean): Promise<number | null> => {
    const from = await log?.counts();
    await page.mouse.move(...off);
    if (up) await page.mouse.up();
    const nudged: Point = [off[0] + 1, off[1] + 1];
    for (let tries = 0; tries < NUDGES; tries++) {
      await page.mouse.move(...(tries % 2 === 0 ? nudged : off));
      if (!log || !from) return null;
      const seen = await arrived(log, from, [off, nudged]);
      if (seen === "gone") return null;
      if (seen) return seen[1] ?? seen[0];
    }
    return null;
  };
  /** One press on `on`, released at `off`, against the page at rest (`start`). Null when the point isn't on the target once hovered. */
  /** One press; its late read comes `lateAfter` after the leave at the earliest. */
  const press = async (targetKey: string, on: Point, off: Point, start: CapturedTree, lateAfter = offHorizon): Promise<Press | null> => {
    const age = await ageOf(page);
    const log = await trackPointer(page, start.backendIdForKey.get(targetKey));
    try {
      const entered = await enter(log, on);
      await until(entered, hoverMs);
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
        const onFor = await since(entered);
        const left = await leave(log, off, true);
        // The release's captures are timed from the leave the page saw, as the control's are.
        await until(left, waitMs);
        const { tree: released, window: releasedRead } = await readSince(left);
        const releaseContext = await watch.since(mark, null, false);
        const releasePlaces = changePlaces(start.snapshot, released.snapshot);
        let late: Press["late"];
        if (changesOf(releasePlaces, noise, releaseContext).length > 0) {
          await until(left, lateAfter);
          const { tree, window } = await readSince(left);
          late = { tree, places: changePlaces(start.snapshot, tree.snapshot), window };
        }
        return { age, onPlaces: changePlaces(hovered.snapshot, pressed.snapshot), onContext, releasePlaces, releaseContext, pressed, released, ...(late ? { late } : {}), onFor, releasedRead };
      } finally {
        await watch.stop();
      }
    } finally {
      await log?.stop();
    }
  };
  /**
   * The control for the press `run`: the same hover and moves with no press, from the press's page
   * age when the page gets there within `alignMs`. It stays on the target for the press's whole window
   * and longer, and waits as long off it, capturing as it goes, so a hover menu that opens or closes on
   * its own delay, or content a timer shows, is seen whichever capture it falls in. Its captures are
   * timed from the page's own log, as the press's are: on from the enter the page saw, off from the
   * leave it saw. Off the target it reads every OFF_POLL_MS until a read starts after the press's
   * late read ended, so that some of its reads bracket that one, as readsAround needs (decision #262).
   */
  const control = async (targetKey: string, on: Point, off: Point, start: CapturedTree, run: Press): Promise<Control> => {
    const lead = run.age - (await ageOf(page));
    if (lead > 0 && lead <= alignMs) await sleep(lead);
    const first = (await captureTree(page)).snapshot;
    const onTrees = [first];
    const offTrees = [first];
    const log = await trackPointer(page, start.backendIdForKey.get(targetKey));
    const watch = await watchContext(page);
    try {
      const mark = await watch.mark();
      const entered = await enter(log, on);
      const onUntil = [hoverMs, hoverMs + waitMs, Math.max(hoverMs + 2 * waitMs, run.onFor ?? 0)];
      for (const wait of onUntil) {
        if (entered === null) await sleep(wait === hoverMs ? hoverMs : waitMs);
        else await until(entered, wait);
        onTrees.push((await captureTree(page)).snapshot);
      }
      const left = await leave(log, off, false);
      const offReads: OffRead[] = [];
      const readOff = async () => {
        const { tree, window } = await readSince(left);
        offReads.push({ tree: tree.snapshot, window });
        return window;
      };
      const firstOff = await readOff();
      if (firstOff === null) {
        // No page times: the fixed waits, as before decision #262, and one read past the press's late one.
        for (let wait = 1; wait <= CONTROL_OFF_WAITS; wait++) {
          await sleep(waitMs);
          await readOff();
        }
        await sleep(offHorizon - CONTROL_OFF_WAITS * waitMs + TIMER_SLACK_MS);
        await readOff();
      } else {
        let last: ReadWindow | null = firstOff;
        for (let wait = 1; wait <= CONTROL_OFF_WAITS && last !== null; wait++) {
          await until(left, wait * waitMs);
          last = await readOff();
        }
        // Then on, until a read starts after the press's late read ended (or after when it was due, when its time isn't known).
        const lateEnd = (run.late?.window?.[1] ?? offHorizon) + TIMER_SLACK_MS;
        while (last !== null && last[0] < lateEnd) {
          await sleep(OFF_POLL_MS);
          last = await readOff();
        }
      }
      offTrees.push(...offReads.map(({ tree }) => tree));
      return {
        places: placesOver([...onTrees, ...offTrees.slice(1)]),
        on: onTrees,
        off: offTrees,
        offReads,
        context: changesOf(new Set(), new Set(), await watch.since(mark, null, false)),
        offFrom: firstOff?.[0] ?? null,
      };
    } finally {
      await watch.stop();
      await log?.stop();
    }
  };
  /**
   * What a press changed, leaving out the noise and what its control showed with no press. A place is
   * left out of the press only when the press left it as one of the control's trees with the pointer
   * on the target shows it. It is left out of the release only when the release
   * left it as one of the control's trees with the pointer off, or around the same time after the leave
   * (readsAround), shows it, and, once the pointer has been off for `lateMs`, as lateAlone finds the
   * hover's own state then; `recheckAfter` says when to press again when it can't tell yet. So a press that writes into a hover hint's place something the
   * hover never shows still counts, and so does a menu that the press pins open where the hover's
   * closes after a delay.
   */
  const changes = (run: Press, without?: Control) => {
    const keep = (found: PointerChange[]) => found.filter((change) => !without?.context.includes(change));
    if (!without) return { onPress: changesOf(run.onPlaces, noise, run.onContext), afterRelease: changesOf(run.releasePlaces, noise, run.releaseContext), recheckAfter: null };
    const mask = new Set([...noise, ...without.places, ...run.onPlaces, ...run.releasePlaces, ...(run.late?.places ?? [])]);
    const lastOn = without.on.at(-1);
    const atRelease = readsAround(without.offReads, run.releasedRead, lastOn);
    const pressedPlaces = [...run.onPlaces].filter((place) => !shownAlone(place, run.pressed.snapshot, without.on, mask));
    let recheckAfter: number | null = null;
    const releasedPlaces = [...run.releasePlaces].filter((place) => {
      if (!run.late || !shownAlone(place, run.released.snapshot, [...without.off, ...atRelease], mask)) return true;
      const state = (tree: A11ySnapshot) => placeState(tree, place, mask);
      const states = without.offReads.map(({ tree, window }) => ({ tree: state(tree), window }));
      const late = lateAlone(state(run.late.tree.snapshot), run.late.window, states, lastOn ? state(lastOn) : undefined);
      if (late.recheckAfter !== null && !noise.has(place)) recheckAfter = Math.max(recheckAfter ?? 0, late.recheckAfter);
      return !late.alone;
    });
    return {
      onPress: keep(changesOf(new Set(pressedPlaces), noise, run.onContext)),
      afterRelease: keep(changesOf(new Set(releasedPlaces), noise, run.releaseContext)),
      recheckAfter,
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
      // A control whose first capture off the target came later after the leave than the press's
      // capture after the release may have missed what the hover still showed then: it runs again.
      let alone: Control | null = null;
      for (let attempt = 0; attempt <= CONTROL_RETRIES; attempt++) {
        const again = (await putBack()) ? await ready(targetKey) : "gone";
        alone = typeof again === "string" ? null : await control(targetKey, again.on, again.off, again.start, once);
        if (!alone || alone.offFrom === null || once.releasedRead === null || alone.offFrom <= once.releasedRead[0]) break;
      }
      if (alone) found = changes(once, alone);
      // The hover was still changing at the press's late read, and the press's state then was one the
      // hover showed around it: the press is made again, read late once the control had settled.
      let lateAfter = offHorizon;
      if (alone && found.recheckAfter !== null) {
        lateAfter = Math.max(offHorizon, found.recheckAfter + TIMER_SLACK_MS + OFF_POLL_MS);
        const next = await ready(targetKey);
        const again = typeof next === "string" ? null : await press(targetKey, next.on, next.off, next.start, lateAfter);
        if (again) {
          found = changes(again, alone);
          if (found.afterRelease.length > 0) await putBack();
        }
      }
      if (!alone) {
        repeated = false;
      } else if (kept(found)) {
        const next = await ready(targetKey);
        const second = typeof next === "string" ? null : await press(targetKey, next.on, next.off, next.start, lateAfter);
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
    targets.push({ ...item, onPress: found.onPress, afterRelease: found.afterRelease, ...(repeated === undefined ? {} : { repeated }), evidence: refs });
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
