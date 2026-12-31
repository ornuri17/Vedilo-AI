// The pointer-cancel probe (decision #196, 2.5.2 Pointer Cancellation; wave 2 card 7 of #70). On each
// target, at most 10, it moves focus onto the target by Tab (so what focus shows is already
// there), rests the real pointer on it and captures the page, presses the button down and
// captures: did the press do something before release? Then it moves the pointer off the target,
// to a point where nothing interactive is under it, releases the button there and captures again:
// is the page as it was before the pointer came, or is what the press did still done? A press that changed something that stayed is made a second time from the page put
// back, so a change a page timer made between two captures isn't taken for the press's.
//
// The targets: the step's target when it is a control the pointer activates (a button, link,
// checkbox, tab, menu item, option, or an element with a click or pointer handler), else the ones
// inside it, in document order. Fields, selects, list boxes and sliders aren't targets: the pointer
// sets them rather than activating them. Targets the executor's guards tag as paying or deleting
// (`skip`, from executor/src/consequence.ts) are never pressed.
//
// What counts as a change: the tree (by semantic key, never focus, and only the nodes that didn't
// change by themselves in a wait before the first press), a new URL or document, a popup, a submit
// (the change-of-context watch, context.ts). A press whose change stayed puts the page back by
// loading the URL it started on again; a page reached by a post, or with state from earlier steps,
// may not come back that way. At the end the pointer goes to rest, focus goes back by Tab and the
// scroll position is restored, and the page is checked: URL, tree, focus, scroll and every field's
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
  /** The wait with no input before the first press, which tells what the page changes by itself. */
  quietMs?: number;
  /** Where the snapshots after a press that changed something go; none are stored without it. */
  evidence?: EvidenceStore;
  /** Prefix of the evidence file names. */
  prefix?: string;
}

export const POINTER_CANCEL_DEFAULTS = { maxTargets: 10, hoverMs: 100, waitMs: CONTEXT_TIMING.dwellMs, quietMs: 500 } as const;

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
  const roles = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "textbox", "searchbox", "combobox", "listbox", "slider", "spinbutton", "scrollbar", "gridcell"];
  const controls = "a[href],button,input,select,textarea,label,summary,option,iframe,[tabindex],[contenteditable],[draggable=true],[onclick],[onmousedown],[onmouseup],[onpointerdown],[onpointerup]," + roles.map((role) => '[role="' + role + '"]').join(",");
  const free = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === target || target.contains(hit)) return false;
    if (hit === document.documentElement || hit === document.body) return true;
    return !hit.closest(controls) && !hit.isContentEditable;
  };
  const points = [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3], [Math.floor(w / 2), h - 3], [w - 3, Math.floor(h / 2)], [2, Math.floor(h / 2)], [Math.floor(w / 2), 2],
    [r.left + r.width / 2, r.top - 24], [r.left + r.width / 2, r.bottom + 24], [r.left - 24, r.top + r.height / 2], [r.right + 24, r.top + r.height / 2]];
  const off = points.find(([x, y]) => free(x, y)) || null;
  return [on, off];
}`;

// A point where nothing interactive is under the pointer, for resting it: as POINTS_FN's off point, with no target.
const REST_FN = `(() => {
  const w = innerWidth, h = innerHeight;
  const points = [[2, 2], [w - 3, 2], [2, h - 3], [w - 3, h - 3], [Math.floor(w / 2), h - 3], [w - 3, Math.floor(h / 2)], [2, Math.floor(h / 2)], [Math.floor(w / 2), 2]];
  for (const [x, y] of points) {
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

const scrollOf = (page: Page) => page.evaluate(() => [scrollX, scrollY] as Point);

/**
 * Runs the probe on the step's target `key`, from the page as it is. It never throws for a page that
 * isn't put back: `notBack` says what isn't, and observePointerCancel turns that into an error.
 */
export async function pointerCancelProbe(page: Page, key: string, tree?: CapturedTree, options: PointerCancelOptions = {}): Promise<PointerCancelRun> {
  const { maxTargets, hoverMs, waitMs, quietMs } = { ...POINTER_CANCEL_DEFAULTS, ...options };
  const skip = new Set(options.skip ?? []);
  const rest = async () => {
    const [x, y] = (await page.evaluate(REST_FN)) as Point;
    await page.mouse.move(x, y);
  };

  // The page at rest, and what it changes by itself in a wait with no input.
  await rest();
  const first = await captureTree(page);
  const quiet = await watchContext(page);
  let alone: RawContextChange | undefined;
  try {
    const mark = await quiet.mark();
    await sleep(quietMs);
    alone = await quiet.since(mark, null, false);
  } finally {
    await quiet.stop();
  }
  const baseline = await captureTree(page);
  const noise = changePlaces(first.snapshot, baseline.snapshot);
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

  /** Loads the start URL again: the one way back from a change that stayed. */
  const putBack = async () => {
    await page.goto(startUrl, { waitUntil: "load" }).catch(() => undefined);
    await rest();
    current = await captureTree(page);
  };
  /** One press on `on`, released at `off`, against the page at rest (`start`). */
  const press = async (targetKey: string, on: Point, off: Point, start: CapturedTree, record: boolean) => {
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
      const onPress = changesOf(changePlaces(hovered.snapshot, pressed.snapshot), noise, await watch.since(mark, null, false));
      await page.mouse.move(...off, { steps: 5 });
      await page.mouse.up();
      await sleep(waitMs);
      const released = await captureTree(page);
      const afterRelease = changesOf(changePlaces(start.snapshot, released.snapshot), noise, await watch.since(mark, null, false));
      const refs: EvidenceRef[] = [];
      if (record && options.evidence && onPress.length > 0) {
        stored += 1;
        const name = `${options.prefix ? `${options.prefix}-` : ""}pointer-cancel-${stored}`;
        refs.push(await options.evidence.putSnapshot(`${name}-pressed.json`, pressed.snapshot));
        refs.push(await options.evidence.putSnapshot(`${name}-released.json`, released.snapshot));
      }
      return { onPress, afterRelease, evidence: refs };
    } finally {
      await watch.stop();
    }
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

  for (const targetKey of pressing) {
    const item = layoutItem(view, targetKey);
    if (!baseline.backendIdForKey.has(targetKey) && (baseline.frames ?? []).some((frame) => isWithin(view, targetKey, frame.rootKey))) {
      skipped.push({ ...item, reason: "frame" });
      continue;
    }
    const first = await ready(targetKey);
    const once = typeof first === "string" ? first : ((await press(targetKey, first.on, first.off, first.start, true)) ?? "no-point");
    if (typeof once === "string") {
      skipped.push({ ...item, reason: once });
      await rest();
      continue;
    }
    const target: PointerCancelTarget = { ...item, onPress: once.onPress, afterRelease: once.afterRelease, evidence: once.evidence };
    evidence.push(...once.evidence);
    if (once.afterRelease.length > 0) await putBack();
    if (once.onPress.length > 0 && once.afterRelease.length > 0) {
      // Made again from the page put back: a change a timer made doesn't happen twice.
      const again = await ready(targetKey);
      const second = typeof again === "string" ? null : await press(targetKey, again.on, again.off, again.start, false);
      target.repeated = Boolean(second && second.onPress.length > 0 && second.afterRelease.length > 0);
      if (second && second.afterRelease.length > 0) await putBack();
    }
    targets.push(target);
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
  if ([...changePlaces(baseline.snapshot, final.snapshot)].some((place) => !noise.has(place))) notBack.push("the page's content");
  if (focusTo === -1 || (await focusedBackendId(page)) !== focusTo) notBack.push("focus");
  if (nowScroll[0] !== startScroll[0] || nowScroll[1] !== startScroll[1]) notBack.push("the scroll position");
  if (![...valuesBefore].every(([field, before]) => valuesAfter.get(field)?.digest === before.digest)) notBack.push("the fields' values");

  const result: Omit<PointerCancelProbe, "evidence"> = {
    kind: "pointer-cancel",
    key,
    targets,
    skipped,
    notTried: chosen.length - pressing.length,
    changedAlone: { nodes: noise.size, context: contextAlone },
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
