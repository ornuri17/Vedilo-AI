// Generic probes: the measurements deterministic checks need. Each works on any page and knows
// nothing about fixtures. All input is trusted (page.keyboard or page.mouse). Page functions only
// read; nothing is dispatched from page scripts.

import type { Page } from "playwright";
import { PNG } from "pngjs";
import type { Bounds, ContextChange, EvidenceRef, FieldStyle, FocusStyle, ProbeResult, TreeDiff } from "@vedilo/shared";
import { callWithObjects, cdpSession, release, resolveNodes } from "./cdp.ts";
import { CONTEXT_TIMING, contextChangeIn, needsReplay, recurred, sleep, watchContext, type RawContextChange, type WatchMark } from "./context.ts";
import { diffSnapshots, hasStateChange } from "./diff.ts";
import type { EvidenceStore } from "./evidence.ts";
import { focusByKeyboard, focusedBackendId, returnFocus } from "./focus.ts";
import { armSettle, waitForSettle } from "./settle.ts";
import { screenshot } from "./states.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

type TabSequence = Extract<ProbeResult, { kind: "tab-sequence" }>;
type FocusStyleProbe = Extract<ProbeResult, { kind: "focus-style" }>;
type ObscuredProbe = Extract<ProbeResult, { kind: "obscured" }>;
type TrapProbe = Extract<ProbeResult, { kind: "trap" }>;
type PasteProbe = Extract<ProbeResult, { kind: "paste" }>;
type PointerProbe = Extract<ProbeResult, { kind: "pointer" }>;
export type FieldStyleProbe = Extract<ProbeResult, { kind: "field-style" }>;
export type SummaryLinkProbe = Extract<ProbeResult, { kind: "summary-link" }>;

const OUTLINE_MARGIN = 8;

const STYLE_FN = `function () {
  const style = getComputedStyle(this);
  const r = this.getBoundingClientRect();
  return {
    style: {
      outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset, boxShadow: style.boxShadow, borderColor: style.borderColor,
      borderWidth: style.borderWidth, backgroundColor: style.backgroundColor, textDecoration: style.textDecorationLine,
    },
    rect: [r.left, r.top, r.width, r.height],
    viewport: [innerWidth, innerHeight],
    scroll: [scrollX, scrollY],
  };
}`;

// arguments[0] is the focused element; the rest are fixed or sticky candidates that may cover it.
// A cover counts as opaque only if its effective opacity is 1 and something between the hit and
// the document paints an opaque background.
const OBSCURED_FN = `function () {
  const [target, ...overlays] = arguments;
  const r = target.getBoundingClientRect();
  const xs = [r.left + 1, r.left + r.width / 2, r.right - 1];
  const ys = [r.top + 1, r.top + r.height / 2, r.bottom - 1];
  const alpha = (color) => {
    const match = /rgba?\\(([^)]+)\\)/.exec(color);
    if (!match) return 0;
    const parts = match[1].split(",").map((part) => part.trim());
    return parts.length === 4 ? Number(parts[3]) : 1;
  };
  const isOpaque = (hit) => {
    let opacity = 1;
    let background = 0;
    for (let element = hit; element && element.nodeType === 1; element = element.parentElement) {
      const style = getComputedStyle(element);
      opacity *= Number(style.opacity);
      if (background === 0 && (alpha(style.backgroundColor) >= 0.99 || style.backgroundImage !== "none")) background = 1;
    }
    return opacity >= 0.99 && background === 1;
  };
  let sampled = 0, covered = 0, opaque = true;
  const coveredBy = new Set();
  for (const x of xs) for (const y of ys) {
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    sampled++;
    const hit = document.elementFromPoint(x, y);
    if (!hit || hit === target || target.contains(hit) || hit.contains(target)) continue;
    covered++;
    if (!isOpaque(hit)) opaque = false;
    overlays.forEach((overlay, index) => { if (overlay && overlay.contains(hit)) coveredBy.add(index); });
  }
  return { rect: [r.left + scrollX, r.top + scrollY, r.width, r.height], sampled, covered, coveredBy: [...coveredBy], opaque };
}`;

interface StyleSample {
  style: FocusStyle;
  /** Viewport coordinates. */
  rect: [number, number, number, number];
  viewport: [number, number];
  scroll: [number, number];
}

interface Shot {
  png: Buffer;
  /** The clipped area in viewport coordinates, and the scroll it was taken at. */
  clip: { x: number; y: number; width: number; height: number };
  scroll: [number, number];
}

async function withObjects<T>(page: Page, backendIds: number[], run: (objectIds: (string | undefined)[]) => Promise<T>): Promise<T> {
  const cdp = await cdpSession(page);
  const group = `vedilo-probe-${Math.random().toString(36).slice(2)}`;
  try {
    return await run(await resolveNodes(cdp, backendIds, group));
  } finally {
    await release(cdp, group);
  }
}

// Whether this element is a frame element whose document holds focus: the top document reports
// the frame element as focused while the focused control is inside the frame. A frame whose
// document can't be read (another origin) is taken to hold focus.
const FOCUS_IN_FRAME_FN = `function () {
  if (this.localName !== "iframe" && this.localName !== "frame") return false;
  let inner = null;
  try { inner = this.contentDocument; } catch { inner = null; }
  if (!inner) return true;
  return inner.hasFocus() || (inner.activeElement !== null && inner.activeElement !== inner.body);
}`;

async function focusIsInFrame(page: Page, backendId: number): Promise<boolean> {
  const cdp = await cdpSession(page);
  return withObjects(page, [backendId], async ([objectId]) => {
    if (!objectId) return false;
    const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: FOCUS_IN_FRAME_FN, objectId, returnByValue: true });
    return result.value === true;
  });
}

async function styleSample(page: Page, backendId: number): Promise<StyleSample | null> {
  const cdp = await cdpSession(page);
  return withObjects(page, [backendId], async ([objectId]) => {
    if (!objectId) return null;
    const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: STYLE_FN, objectId, returnByValue: true });
    return result.value as StyleSample;
  });
}

/** Screenshots an element's box plus the margin a focus indicator is drawn in. */
async function clipShot(page: Page, sample: StyleSample): Promise<Shot | null> {
  const [left, top, width, height] = sample.rect;
  const [viewportWidth, viewportHeight] = sample.viewport;
  const x = Math.max(0, Math.floor(left - OUTLINE_MARGIN));
  const y = Math.max(0, Math.floor(top - OUTLINE_MARGIN));
  const right = Math.min(viewportWidth, Math.ceil(left + width + OUTLINE_MARGIN));
  const bottom = Math.min(viewportHeight, Math.ceil(top + height + OUTLINE_MARGIN));
  if (right <= x || bottom <= y) return null;
  const clip = { x, y, width: right - x, height: bottom - y };
  const png = await screenshot(page, { clip, caret: "hide", animations: "disabled" });
  return { png, clip, scroll: sample.scroll };
}

/**
 * Whether two shots of the same element differ, ignoring the area around `mask` (the element that
 * has focus during the unfocused shot, whose own indicator may reach into the margin). Null when
 * the shots can't be compared: different scroll or different size.
 */
export function shotsDiffer(focused: Shot, unfocused: Shot, mask?: [number, number, number, number]): boolean | null {
  if (focused.scroll[0] !== unfocused.scroll[0] || focused.scroll[1] !== unfocused.scroll[1]) return null;
  const a = PNG.sync.read(focused.png);
  const b = PNG.sync.read(unfocused.png);
  if (a.width !== b.width || a.height !== b.height) return null;
  const scale = a.width / focused.clip.width;
  const masked = (px: number, py: number) => {
    if (!mask) return false;
    const vx = unfocused.clip.x + px / scale;
    const vy = unfocused.clip.y + py / scale;
    const [left, top, width, height] = mask;
    return vx >= left - OUTLINE_MARGIN && vx <= left + width + OUTLINE_MARGIN && vy >= top - OUTLINE_MARGIN && vy <= top + height + OUTLINE_MARGIN;
  };
  for (let py = 0; py < a.height; py++) {
    for (let px = 0; px < a.width; px++) {
      if (masked(px, py)) continue;
      const offset = (py * a.width + px) * 4;
      if (a.data[offset] !== b.data[offset] || a.data[offset + 1] !== b.data[offset + 1] || a.data[offset + 2] !== b.data[offset + 2] || a.data[offset + 3] !== b.data[offset + 3]) {
        return true;
      }
    }
  }
  return false;
}

/**
 * An outline whose style is none isn't painted, so its width, colour and offset can't make the
 * focused and unfocused states look different (CSS UI 4: outline-width computes to 0 when the
 * style is none). Browsers still change those on focus, so they are left out of the comparison.
 */
function paintedFocusStyle(style: FocusStyle): FocusStyle {
  return style.outlineStyle === "none" ? { ...style, outlineWidth: "0px", outlineColor: "", outlineOffset: "" } : style;
}

/** True when two samples of an element's focus-related styles would paint the same. */
export function sameFocusStyle(a: FocusStyle, b: FocusStyle): boolean {
  const left = paintedFocusStyle(a);
  const right = paintedFocusStyle(b);
  return (Object.keys(left) as (keyof FocusStyle)[]).every((name) => left[name] === right[name]);
}

/** Scrolls without animation and waits a frame. A measurement step, not input: focus doesn't move. */
export async function scrollTo(page: Page, [x, y]: [number, number]): Promise<void> {
  await page.evaluate(([left, top]) => {
    window.scrollTo({ left, top, behavior: "instant" });
    return new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  }, [x, y] as [number, number]);
}

const sameScroll = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];

async function obscured(page: Page, tree: CapturedTree, key: string, backendId: number): Promise<ObscuredProbe | null> {
  const overlayKeys = tree.snapshot.order.filter((candidate) => tree.snapshot.nodes[candidate]!.dom?.fixedOrSticky);
  const overlayIds = overlayKeys.map((candidate) => tree.backendIdForKey.get(candidate) ?? -1);
  return withObjects(page, [backendId, ...overlayIds], async ([target, ...overlays]) => {
    if (!target) return null;
    const cdp = await cdpSession(page);
    const args = [target, ...overlays].map((objectId) => (objectId ? { objectId } : { value: null }));
    const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: OBSCURED_FN, objectId: target, arguments: args, returnByValue: true });
    const value = result.value as { rect: [number, number, number, number]; sampled: number; covered: number; coveredBy: number[]; opaque: boolean };
    const [x, y, width, height] = value.rect;
    return {
      kind: "obscured",
      key,
      bounds: { x, y, width, height },
      sampledPoints: value.sampled,
      coveredPoints: value.covered,
      coveredBy: value.coveredBy.map((index) => overlayKeys[index]!),
      fullyCovered: value.sampled > 0 && value.covered === value.sampled,
      opaque: value.opaque,
    };
  });
}

/** Presses of one Tab, at most, while the page never gets the key (decision #223). */
const TAB_PRESSES = 3;

export interface TraversalResult {
  tree: CapturedTree;
  sequence: TabSequence;
  focusStyles: FocusStyleProbe[];
  obscured: ObscuredProbe[];
}

/**
 * Tabs through the page from its current state, recording the tab sequence, each stop's focused
 * and unfocused appearance (computed styles and a screenshot of its box), and whether overlays
 * cover it. A stop's unfocused sample is taken after Tab moves focus on, at the same scroll.
 */
export async function keyboardTraversal(
  page: Page,
  {
    maxStops = 60,
    evidence: store,
    dwellMs = CONTEXT_TIMING.dwellMs,
    idleMs = CONTEXT_TIMING.idleMs,
    replayChanges = true,
  }: {
    maxStops?: number;
    evidence?: EvidenceStore;
    dwellMs?: number;
    idleMs?: number;
    /** False: record each change of context as seen, without making it again. The probes' default is true. */
    replayChanges?: boolean;
  } = {},
): Promise<TraversalResult> {
  // Screenshots are still taken and compared in memory; they are stored only where the store keeps them.
  const evidence = store?.accepts?.("screenshot") === false ? undefined : store;
  let tree = await captureTree(page);
  const stops: TabSequence["stops"] = [];
  const focusStyles: FocusStyleProbe[] = [];
  const obscuredProbes: ObscuredProbe[] = [];
  let pending: { key: string; backendId: number; focused: StyleSample; shot: Shot | null } | null = null;
  let cycled = false;

  // Called after Tab has moved focus on: the pending stop is now unfocused. `nowFocusedId` is the
  // element that has focus at that moment, masked out of the comparison. When moving focus
  // scrolled the page, the scroll of the focused shot is restored for the unfocused one, then put back.
  // While the stop itself still has focus, the sample waits for a later Tab.
  const finishPending = async (nowFocusedId: number | null) => {
    if (!pending || nowFocusedId === pending.backendId) return;
    let unfocused = await styleSample(page, pending.backendId);
    const moved = unfocused && pending.shot && !sameScroll(unfocused.scroll, pending.shot.scroll) ? unfocused.scroll : null;
    if (moved && pending.shot) {
      await scrollTo(page, pending.shot.scroll);
      unfocused = await styleSample(page, pending.backendId);
    }
    const nowFocused = nowFocusedId === null ? null : await styleSample(page, nowFocusedId);
    if (unfocused) {
      const shot = await clipShot(page, unfocused);
      const refs: EvidenceRef[] = [];
      if (evidence && pending.shot && shot) {
        refs.push(await evidence.put("screenshot", `focus-${pending.key}-focused.png`, pending.shot.png));
        refs.push(await evidence.put("screenshot", `focus-${pending.key}-unfocused.png`, shot.png));
      }
      focusStyles.push({
        kind: "focus-style",
        key: pending.key,
        unfocused: unfocused.style,
        focused: pending.focused.style,
        styleChanged: !sameFocusStyle(unfocused.style, pending.focused.style),
        screenshotChanged: shot && pending.shot ? shotsDiffer(pending.shot, shot, nowFocused?.rect) : null,
        evidence: refs,
      });
    }
    if (moved) await scrollTo(page, moved);
    pending = null;
  };

  // The change-of-context watch (decision #96): each stop is checked right before the next Tab, at
  // least `dwellMs` after focus landed there, and gets a contextChange only when focus landing there
  // changed the context. A change the document survived is tested by making the Tab press again.
  // A stop's window runs from the key going down for the Tab that put focus there to the key going
  // down for the next one (decision #207): the check right before the next Tab ends it as far as it
  // can, the next Tab starts from the mark that check took, and a focus move between the two (a page
  // timer) is found from where focus was when the next key went down, and is put on the stop.
  const watch = await watchContext(page);
  const focusable = Object.values(tree.snapshot.nodes).filter((node) => node.states.focusable).length;
  type Stop = TabSequence["stops"][number];
  let watched: { stop: Stop; mark: WatchMark; landed: number; at: number; before: number | null } | null = null;
  let navigated = false;
  // The walk's tree from before a modal dialog the page opened made the page behind it inert: the
  // tree captured with it open leaves out the elements behind it, which earlier stops are on.
  let earlier: CapturedTree | undefined;

  // Every Tab of the walk, from `mark` (taken before it when not given). Chromium drops a key press
  // made while the page opens a window: the page gets no keydown and focus stays where it was. That
  // press is made again, so the walk's path doesn't depend on when a page timer opens one (decision #223).
  // A Tab made with focus inside a frame never is: the top document can't tell whether it arrived.
  const pressTab = async (mark?: WatchMark) => {
    const from = mark ?? (await watch.mark());
    for (let press = 1; ; press++) {
      await page.keyboard.press("Tab");
      if (press === TAB_PRESSES || !(await watch.keyLost(from))) return;
    }
  };

  // Makes the Tab press again from `before`, where focus was when it was first pressed. Undefined
  // when the same change happened again, else why it couldn't be tied to the press.
  const replay = async (raw: RawContextChange, before: number | null): Promise<ContextChange["unconfirmed"]> => {
    const start = await watch.mark();
    try {
      // A modal dialog the page opened since the walk began (showModal) makes the page behind it
      // inert, so Tab can't get back (review of PR 302). It does so wherever focus is: in the dialog,
      // or on the document, where a Tab from the dialog's last element puts it when the dialog
      // opened after the stop's window was read and before the next Tab went down (issue #308).
      if (raw.focus && (await watch.newModalOpen())) {
        // Opened while focus landing on the element was still being handled: its own focus handlers
        // did it, since no timer can run inside that dispatch.
        if (await watch.movedInDispatch(raw.focus.from)) return undefined;
        // Else a handler's timer or a page timer did. Escape closes the dialog, which gives focus
        // back to the element that had it when it opened, and Shift+Tab, pressed right after, takes
        // it off the element the change came from (a handler's pending timer may still open the
        // dialog once more, and it then gives focus back to where focus was). Once the dialog is
        // closed with focus off that element, the Tab press is made again as below: the wait with no
        // key pressed runs with the dialog closed, so a page timer that opens it again shows itself
        // there, and only then does focus land on the element. A handler that opens the dialog again
        // before Shift+Tab reaches the page (a 0 ms timer) leaves no such moment: not replayed.
        for (let round = 0; round < 3 && (await watch.newModalOpen()); round++) {
          await page.keyboard.press("Escape"); // closes the top modal dialog, with focus in it or on the document
          await page.keyboard.press("Shift+Tab"); // inside the dialog when Escape didn't close it: focus stays in it
          await sleep(dwellMs);
        }
        if (watch.navigatedSince(start)) {
          navigated = true;
          return "not-replayed";
        }
        if (await watch.newModalOpen()) return "not-replayed";
      }
      // With the document holding focus, Tab goes on from where focus last was (an element that
      // blurred itself), not from the start: go round to the document first.
      const found = await focusedBackendId(page);
      if (before === null && found === null) await pressTab();
      const back = await returnFocus(page, before, 2 * focusable + 10, pressTab);
      if (watch.navigatedSince(start)) navigated = true;
      if (navigated) return "not-replayed";
      if (!back.returned) {
        // Tab can't get back (a focus trap the walk came into from outside): put focus back where
        // the replay found it, so the walk goes on from there. The stop's sample waits for the walk's next Tab.
        await returnFocus(page, found, 2 * focusable + 10, pressTab);
        if (watch.navigatedSince(start)) navigated = true;
        return "not-replayed";
      }
      // Focus is on `before`, which isn't the stop: the stop's unfocused sample is taken now, at its
      // own scroll, before the press below puts focus on it again.
      await finishPending(before);
      const alone = await watch.actsAlone(idleMs, before);
      // The press is made whatever the wait found, so the walk goes on from the same place.
      const mark = await watch.mark();
      await pressTab(mark);
      const landed = await focusedBackendId(page);
      await sleep(dwellMs);
      const again = await watch.since(mark, landed);
      if (watch.navigatedSince(mark)) navigated = true;
      if (alone) return "page-acts-alone";
      return recurred(raw, again) ? undefined : "not-reproduced";
    } catch (error) {
      if (!watch.navigatedSince(start)) throw error;
      navigated = true; // a Tab on the way loaded a new document
      return "not-replayed";
    }
  };
  // A walk that wraps inside a dialog visits the same elements again: each change is made again
  // once, keyed by the stop and the element focus moved from.
  const replayed = new Map<string, ContextChange["unconfirmed"] | null>();
  const record = async (stop: Stop, raw: RawContextChange, before: number | null, known?: ContextChange) => {
    const change = known ?? (await contextChangeIn(page, tree, raw, earlier));
    if (!change) return;
    if (change.url?.newDocument) navigated = true;
    else if (replayChanges && needsReplay(raw)) {
      const cacheKey = `${stop.key} ${raw.focus?.from ?? ""}`;
      if (!replayed.has(cacheKey)) replayed.set(cacheKey, (await replay(raw, before)) ?? null);
      const unconfirmed = replayed.get(cacheKey);
      if (unconfirmed) change.unconfirmed = unconfirmed;
    }
    stop.contextChange = change;
  };
  // Checks the watched stop. Returns it with the mark its check ended at, for the next Tab to start
  // from, while it has no change: a change after that mark is still the stop's.
  type Open = { stop: Stop; landed: number; before: number | null; end: WatchMark };
  const checkWatched = async (): Promise<Open | undefined> => {
    if (!watched) return undefined;
    const { stop, mark, landed, at, before } = watched;
    watched = null;
    const wait = dwellMs - (Date.now() - at);
    if (wait > 0) await sleep(wait);
    const { change: raw, end } = await watch.close(mark, landed);
    if (raw) await record(stop, raw, before);
    return end && !stop.contextChange ? { stop, landed, before, end } : undefined;
  };
  // Whether focus had moved off the open stop when the Tab after it went down: then that Tab went on
  // from somewhere else, and the move is the stop's change. Once the change is made again, focus is
  // back on the stop (or where the replay left it), and the walk goes on from there instead of from
  // `landedAt`, where that Tab put it.
  const movedBeforePress = async (open: Open, landedAt: number | null): Promise<boolean> => {
    const key = await watch.keyDown(open.end);
    if (!key?.moved) return false;
    await record(open.stop, { focus: { from: open.landed, to: key.focused } }, open.before);
    return open.stop.contextChange !== undefined && (await focusedBackendId(page)) !== landedAt;
  };
  // A Tab that loaded a new document before the probe could read where focus went (Chromium holds
  // the key press until the new document is in, and the old one takes its elements with it): the
  // walk ends there, and the change has no stop.
  let lastPressChange: ContextChange | undefined;
  const endWith = async (mark: WatchMark) => {
    const { focus: _focus, ...rest } = (await watch.since(mark, null)) ?? {};
    lastPressChange = { url: { sameOrigin: true, newDocument: true }, ...rest };
    navigated = true;
  };

  let presses = 0;
  let endedInModal = false;
  try {
    while (presses < maxStops) {
      const open = await checkWatched();
      if (navigated) break; // a new document: the rest of the walk would be on another page
      const mark = open?.end ?? (await watch.mark());
      const before = mark.active;
      await pressTab(mark);
      const at = Date.now();
      presses++;
      // Where focus is now, and the stop: where the Tab put focus, once the page's handlers for focus
      // landing there had run. The two differ when a page timer, even one of 0 ms, moved focus on
      // before this read; the move is then the stop's change, as it is when the timer comes later
      // (decision #219).
      const now = await watch.mark();
      await finishPending(now.active);
      const backendId = (await watch.heldAfterKey(mark)) ?? now.active;
      if (backendId === null && watch.navigatedSince(mark)) {
        await endWith(mark);
        break;
      }
      if (open && (await movedBeforePress(open, now.active))) continue;
      if (navigated) break; // making the change again loaded a new document
      if (backendId === null) {
        // Focus landed on an element and was taken off it again, to the page itself: a stop with that change.
        const raw = await watch.since(mark, null);
        const change = raw?.focus ? await contextChangeIn(page, tree, raw, earlier) : undefined;
        if (raw && change?.focus) {
          const stop: Stop = { key: change.focus.from };
          const bounds = tree.snapshot.nodes[change.focus.from]?.bounds;
          if (bounds) stop.bounds = bounds;
          stops.push(stop);
          await record(stop, raw, before, change);
          continue;
        }
        cycled = stops.length > 0;
        break; // focus left the page's sequence
      }
      let key = tree.keyForBackendId.get(backendId);
      if (key === undefined) {
        const previous = tree;
        tree = await captureTree(page);
        if (!earlier && stops.some((stop) => !tree.snapshot.nodes[stop.key])) earlier = previous;
        key = tree.keyForBackendId.get(backendId);
        if (key === undefined) {
          if (watch.navigatedSince(mark)) await endWith(mark);
          break;
        }
      }
      // Focus inside a frame: the probes below measure the frame element in the top document, not
      // the control that has focus, so it gets none (decision #169). Each Tab
      // inside the frame reports the same frame element; it stays one stop.
      const inFrame = await focusIsInFrame(page, backendId);
      if (inFrame && stops.at(-1)?.key === key) continue;
      if (stops.length > 0 && key === stops[0]!.key) {
        cycled = true;
        break;
      }
      const stop: Stop = { key };
      const bounds = tree.snapshot.nodes[key]?.bounds;
      if (bounds) stop.bounds = bounds;
      stops.push(stop);
      watched = { stop, mark, landed: backendId, at, before };
      if (inFrame) continue;
      // A focused sample is one only while the stop has focus from before its style is read to after
      // its shot. When focus moved off it in between, or before (a timer), the walk keeps no focused
      // shot, so the record says the two states couldn't be compared rather than show the stop unfocused twice.
      const focused = await styleSample(page, backendId);
      if (focused) {
        const shot = await clipShot(page, focused);
        const after = await watch.mark();
        const held = now.active === backendId && after.active === backendId && after.focus === now.focus;
        pending = { key, backendId, focused, shot: held ? shot : null };
      }
      const cover = await obscured(page, tree, key, backendId);
      if (cover) obscuredProbes.push(cover);
    }
    await checkWatched();
    if (pending && !navigated) {
      await pressTab();
      await finishPending(await focusedBackendId(page));
    }
    // A modal dialog the page opened during the walk is still open, wherever focus is (in it, on the
    // document): the page behind it is inert, so the walk couldn't reach the controls there.
    if (!navigated && (await watch.newModalOpen())) endedInModal = true;
  } finally {
    await watch.stop();
  }
  const sequence: TabSequence = { kind: "tab-sequence", stops, cycled, maxStopsReached: !cycled && !navigated && presses >= maxStops };
  if (!watch.inPage) sequence.contextNotWatched = true;
  if (lastPressChange) sequence.lastPressChange = lastPressChange;
  if (endedInModal) sequence.endedInModal = true;
  // Stops and changes on elements behind the modal are keys of the tree from before it opened.
  const cited = stops.flatMap((stop) => [stop.key, ...(stop.contextChange?.focus ? [stop.contextChange.focus.from] : [])]);
  if (earlier && cited.some((key) => !tree.snapshot.nodes[key] && earlier!.snapshot.nodes[key])) sequence.behindModal = earlier.snapshot;
  return { tree, sequence, focusStyles, obscured: obscuredProbes };
}

const CONTAINS_FOCUS_FN = `function () {
  const visible = this.isConnected && this.getClientRects().length > 0;
  return { inside: visible && this.contains(document.activeElement), visible };
}`;

/**
 * From a state where focus is inside `containerKey`, tries to leave with Tab, Shift+Tab and
 * Escape (each up to `limit` times), then Enter and Space on each control reached inside.
 */
export async function trapProbe(page: Page, tree: CapturedTree, containerKey: string, { limit = 12 } = {}): Promise<TrapProbe> {
  const backendId = tree.backendIdForKey.get(containerKey);
  const result: TrapProbe = { kind: "trap", containerKey, trail: [], escaped: false, controlsTried: [] };
  if (backendId === undefined) return result;
  const cdp = await cdpSession(page);
  const state = () =>
    withObjects(page, [backendId], async ([objectId]) => {
      if (!objectId) return { inside: false, visible: false };
      const { result: value } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: CONTAINS_FOCUS_FN, objectId, returnByValue: true });
      return value.value as { inside: boolean; visible: boolean };
    });
  const reached = new Set<string>();
  const press = async (key: string): Promise<boolean> => {
    await page.keyboard.press(key);
    const now = await state();
    const focused = await focusedBackendId(page);
    const focusedKey = focused === null ? tree.snapshot.rootKey : tree.keyForBackendId.get(focused);
    result.trail.push(`${key}:${focusedKey ?? "unknown"}${now.inside ? "" : ":outside"}`);
    if (now.inside && focusedKey && focusedKey !== containerKey) reached.add(focusedKey);
    if (!now.inside) {
      result.escaped = true;
      result.escapedWith = key;
    }
    return !now.inside;
  };
  if (!(await state()).inside) return result; // precondition: focus must start inside
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let count = 0; count < limit; count++) if (await press(key)) return result;
  }
  if (await press("Escape")) return result;
  for (const control of reached) {
    result.controlsTried.push(control);
    const attempt = await focusByKeyboard(page, control, tree, limit);
    if (!attempt.reached) continue;
    for (const key of ["Enter", "Space"]) {
      if (await press(key)) {
        result.escapedWith = `${key} on ${control}`;
        return result;
      }
    }
  }
  return result;
}

/**
 * Writes known text to the clipboard, focuses `key` by keyboard, pastes with the shortcut and checks the value.
 * When Tab can't reach the field, `reached` is false and nothing is pasted.
 */
export async function pasteProbe(page: Page, tree: CapturedTree, key: string): Promise<PasteProbe> {
  const text = "Paste-check-2026";
  const result: PasteProbe = { kind: "paste", key, clipboardAvailable: false, reached: false, pasted: false };
  try {
    await page.evaluate((value) => navigator.clipboard.writeText(value), text);
    result.clipboardAvailable = true;
  } catch {
    return result;
  }
  const attempt = await focusByKeyboard(page, key, tree);
  const backendId = attempt.tree.backendIdForKey.get(key);
  if (!attempt.reached || backendId === undefined) return result;
  result.reached = true;
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ControlOrMeta+V");
  const value = await withObjects(page, [backendId], async ([objectId]) => {
    if (!objectId) return "";
    const cdp = await cdpSession(page);
    const { result: read } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: "function () { return this.value ?? ''; }", objectId, returnByValue: true });
    return String(read.value);
  });
  result.pasted = value === text;
  return result;
}

// A digest of each field's value or checked state, so a caller can tell whether a probe changed it
// without the value leaving the page. Not a secure hash: it is compared in memory, never stored.
const FIELD_VALUE_FN = `function () {
  return Array.from(arguments).map((field) => {
    if (!field) return null;
    const checkable = field.type === "checkbox" || field.type === "radio";
    const value = checkable ? String(field.checked) : String(field.value ?? "");
    let hash = 5381;
    for (let index = 0; index < value.length; index++) hash = (hash * 33 + value.charCodeAt(index)) >>> 0;
    return { empty: checkable ? !field.checked : value === "", digest: value.length + ":" + hash };
  });
}`;

export interface FieldValueFact {
  /** Nothing typed, or not checked. */
  empty: boolean;
  /** A digest of the value, to compare before and after a probe. Never the value itself. */
  digest: string;
}

/** Whether each field is empty, and a digest of its value. Values themselves are never returned. */
export function fieldValueFacts(page: Page, tree: CapturedTree, keys: string[]): Promise<Map<string, FieldValueFact>> {
  return perField<FieldValueFact>(page, tree, keys, FIELD_VALUE_FN);
}

/** Clicks the centre of `key` with the real pointer and reports whether the page state changed. */
export async function pointerProbe(page: Page, tree: CapturedTree, key: string): Promise<PointerProbe & { after: CapturedTree }> {
  const backendId = tree.backendIdForKey.get(key);
  const cdp = await cdpSession(page);
  if (backendId !== undefined) await cdp.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: backendId }).catch(() => undefined);
  const before = await captureTree(page);
  const sample = backendId !== undefined ? await styleSample(page, backendId) : null;
  if (!sample) {
    const empty: TreeDiff = diffSnapshots(before.snapshot, before.snapshot);
    return { kind: "pointer", key, stateChanged: false, diff: empty, after: before };
  }
  const [left, top, width, height] = sample.rect;
  await armSettle(page);
  await page.mouse.click(left + width / 2, top + height / 2);
  await waitForSettle(page);
  const after = await captureTree(page);
  const diff = diffSnapshots(before.snapshot, after.snapshot);
  return { kind: "pointer", key, stateChanged: hasStateChange(diff), diff, after };
}

const FIELD_STATE_FN = `function () {
  return Array.from(arguments).map((field) => {
    if (!field) return null;
    const style = getComputedStyle(field);
    const empty = field.type === "checkbox" || field.type === "radio" ? !field.checked : !field.value;
    return {
      style: {
        borderColor: style.borderColor, borderWidth: style.borderWidth, borderStyle: style.borderStyle,
        outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor,
        boxShadow: style.boxShadow, backgroundColor: style.backgroundColor,
      },
      focused: document.activeElement === field,
      valid: field.validity ? field.validity.valid : null,
      requiredEmpty: Boolean(field.required) && empty,
    };
  });
}`;

export interface FieldState {
  style: FieldStyle;
  focused: boolean;
  valid: boolean | null;
  requiredEmpty: boolean;
}

/** Runs `fn` (one result per argument, null to skip) over the fields of `keys` still in the page. */
async function perField<T>(page: Page, tree: CapturedTree, keys: string[], fn: string): Promise<Map<string, T>> {
  const present = keys.filter((key) => tree.backendIdForKey.has(key));
  const out = new Map<string, T>();
  if (present.length === 0) return out;
  await withObjects(page, present.map((key) => tree.backendIdForKey.get(key)!), async (objectIds) => {
    const usable = objectIds.flatMap((id, index) => (id ? [{ id, key: present[index]! }] : []));
    if (usable.length === 0) return;
    const values = await callWithObjects<(T | null)[]>(await cdpSession(page), fn, usable.map((entry) => entry.id));
    usable.forEach((entry, index) => {
      const value = values[index];
      if (value) out.set(entry.key, value);
    });
  });
  return out;
}

/** Reads each field's appearance, focus and validity. Values themselves are never returned. */
export function fieldStates(page: Page, tree: CapturedTree, keys: string[]): Promise<Map<string, FieldState>> {
  return perField<FieldState>(page, tree, keys, FIELD_STATE_FN);
}

/** Pairs field states from before and after a step into field-style probe results. */
export function fieldStyleProbes(before: Map<string, FieldState>, after: Map<string, FieldState>): FieldStyleProbe[] {
  const probes: FieldStyleProbe[] = [];
  for (const [key, then] of before) {
    const now = after.get(key);
    if (!now) continue;
    probes.push({
      kind: "field-style",
      key,
      before: then.style,
      after: now.style,
      focusedBefore: then.focused,
      focusedAfter: now.focused,
      validAfter: now.valid,
      requiredEmptyAfter: now.requiredEmpty,
    });
  }
  return probes;
}

/** Activates an error-summary link by keyboard and reports whether focus landed on its target field. */
export async function summaryLinkProbe(page: Page, tree: CapturedTree, linkKey: string, targetKey: string): Promise<SummaryLinkProbe> {
  const attempt = await focusByKeyboard(page, linkKey, tree);
  if (!attempt.reached) return { kind: "summary-link", linkKey, targetKey, reached: false, focusedTarget: false };
  await page.keyboard.press("Enter");
  await page.waitForTimeout(100);
  const after = await captureTree(page);
  return { kind: "summary-link", linkKey, targetKey, reached: true, focusedTarget: after.snapshot.focusedKey === targetKey };
}

/** Bounds of a node in document coordinates, from the tree. */
export function boundsOf(tree: CapturedTree, key: string): Bounds | undefined {
  return tree.snapshot.nodes[key]?.bounds;
}
