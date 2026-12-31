// The motion-watch probe (2.2.2 Pause, Stop, Hide; decision #195, wave 2 card 5, on the slot decision
// #190 made for it). It watches the view for 5.5 s and sends no input:
// - Animations: at the start, `document.getAnimations()` on the document's timeline that are running and
//   infinite, or due to end more than 5 s later. The probe holds them (a CDP object group, nothing is
//   set on the page) and reads them again at the end: still running, and is their target drawn (shown,
//   not transparent, not clipped away)?
// - Marquees: a `<marquee>` moves in the browser's own shadow tree, which `getAnimations()` doesn't
//   list, so where its text is drawn (a Range's box) is read at each tick: did it move in the last second?
// - Text: the tree is read every 0.5 s, and each read is compared with the one before. A region is a
//   node that is the same DOM node in both reads and whose own text or children changed, with its text
//   different; the reads in which each region changed are listed, so the check can tell content that
//   kept updating to the end from a page that finished loading in a few steps.
// Then each thing's section (the nearest sectioning element or landmark in the tree) and the controls
// shown there are counted, which the check needs: whether a control pauses the content can't be told.
//
// Reads only: no input, no page script left behind, nothing written to the page. Only the scrubbed,
// cut facts are kept, never a source or URL. Top document only.

import type { CDPSession, Page } from "playwright";
import type { A11ySnapshot, MotionAnimation, MotionAnimationType, MotionHiddenBy, MotionMarquee, MotionRegion, MotionSection, MotionWatchProbe } from "@vedilo/shared";
import { cdpSession, release } from "./cdp.ts";
import { subtreeText } from "./diff.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubText } from "./scrub.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { isWithin, visible } from "./tree.ts";

/** How long the view is watched: more than 5 s, the time 2.2.2 gives moving content. */
export const MOTION_WINDOW_MS = 5_500;
/** How often the tree and the marquees are read during the watch. */
export const MOTION_READ_EVERY_MS = 500;
/** An animation is kept at the start when it is infinite or has more than this left: 2.2.2's 5 s. */
export const MOTION_LONGER_THAN_MS = 5_000;
/** A marquee is moving when its text moved within this long before the end. */
const MARQUEE_MOVING_WITHIN_MS = 1_000;

export const MAX_MOTION_ANIMATIONS = 50;
export const MAX_MOTION_MARQUEES = 10;
export const MAX_MOTION_REGIONS = 10;
const MAX_TEXT = 80;
const MAX_TEXTS = 3;
const MAX_PROPERTIES = 10;
/** An element with no node in the tree is keyed by its nearest ancestor that has one, at most this many levels up. */
const MAX_ANCESTORS = 8;

const SECTION_TAGS = new Set(["figure", "section", "article", "aside", "nav", "main", "header", "footer", "details", "dialog"]);
const SECTION_ROLES = new Set(["figure", "region", "article", "complementary", "navigation", "main", "banner", "contentinfo", "dialog", "alertdialog"]);
const CONTROL_ROLES = new Set(["link", "button", "checkbox", "switch", "radio", "tab", "menuitem", "menuitemcheckbox", "menuitemradio"]);

export interface MotionOptions {
  /** How long to watch, in ms. Tests shorten it. */
  windowMs?: number;
  /** How often to read, in ms. */
  readEveryMs?: number;
}

/** An animation as the start read sees it. */
interface StartAnimation {
  type: MotionAnimationType;
  name: string;
  pseudoElement?: string;
  properties: string[];
  infinite: boolean;
  remainingMs: number | null;
  currentTime: number | null;
}

interface StartRead {
  animations: StartAnimation[];
  animationsNotRead: number;
  marquees: number;
  marqueesNotRead: number;
}

/**
 * Runs in the page at the start. Returns an array: the facts as JSON, the animations kept and the
 * marquees, which the probe holds for the later reads. Reads only.
 */
function startRead(options: { longerThanMs: number; maxAnimations: number; maxMarquees: number; maxProperties: number }): unknown[] {
  const kept: Animation[] = [];
  const facts: StartAnimation[] = [];
  let past = 0;
  for (const animation of document.getAnimations()) {
    if (animation.timeline !== document.timeline || animation.playState !== "running" || animation.playbackRate === 0) continue;
    const effect = animation.effect;
    if (!(effect instanceof KeyframeEffect) || !effect.target) continue;
    const timing = effect.getComputedTiming();
    const end = Number(timing.endTime ?? 0);
    const local = Number(timing.localTime ?? 0);
    const rate = animation.playbackRate;
    const infinite = end === Infinity && rate > 0;
    const remainingMs = infinite ? null : rate > 0 ? (end - local) / rate : local / -rate;
    if (!infinite && (remainingMs ?? 0) <= options.longerThanMs) continue;
    if (kept.length >= options.maxAnimations) {
      past += 1;
      continue;
    }
    const type: MotionAnimationType = typeof CSSAnimation !== "undefined" && animation instanceof CSSAnimation ? "css-animation" : typeof CSSTransition !== "undefined" && animation instanceof CSSTransition ? "css-transition" : "web-animation";
    const name = type === "css-animation" ? (animation as CSSAnimation).animationName : type === "css-transition" ? (animation as CSSTransition).transitionProperty : animation.id;
    const properties: string[] = [];
    for (const frame of effect.getKeyframes()) {
      for (const property of Object.keys(frame)) {
        if (["offset", "computedOffset", "easing", "composite"].includes(property) || properties.includes(property)) continue;
        if (properties.length < options.maxProperties) properties.push(property);
      }
    }
    const current = animation.currentTime;
    kept.push(animation);
    facts.push({
      type,
      name,
      ...(effect.pseudoElement ? { pseudoElement: effect.pseudoElement } : {}),
      properties,
      infinite,
      remainingMs: remainingMs === null ? null : Math.round(remainingMs),
      currentTime: current === null ? null : Number(current),
    });
  }
  const marquees = Array.from(document.querySelectorAll("marquee"));
  const read: StartRead = { animations: facts, animationsNotRead: past, marquees: Math.min(marquees.length, options.maxMarquees), marqueesNotRead: Math.max(0, marquees.length - options.maxMarquees) };
  return [JSON.stringify(read), kept, marquees.slice(0, options.maxMarquees)];
}

/** Runs in the page at each tick: where each marquee's content is drawn, as "x,y". Reads only (a Range isn't part of the document). */
function marqueePositions(marquees: Element[]): string[] {
  return marquees.map((marquee) => {
    const range = document.createRange();
    range.selectNodeContents(marquee);
    const box = range.getBoundingClientRect();
    return `${Math.round(box.left * 10) / 10},${Math.round(box.top * 10) / 10}`;
  });
}

interface EndThing {
  /** Element numbers: the target, then its ancestors, nearest first. */
  chain: number[];
  visible: boolean;
  hiddenBy?: MotionHiddenBy;
  clipUnread?: true;
}

/**
 * Runs in the page at the end. For each animation: is it still running with its time moved on since
 * `startTimes`, and is its target drawn? For each marquee: is it drawn? Returns an array: the facts
 * as JSON, then the elements they number, so each can be turned into a tree key. Reads only.
 */
function endRead(animations: Animation[], marquees: Element[], startTimes: (number | null)[], maxAncestors: number): unknown[] {
  const elements: Element[] = [];
  // The element that draws `element`: its slot when it is slotted, its parent, or its shadow root's host.
  const above = (element: Element): Element | null => element.assignedSlot ?? element.parentElement ?? ((element.getRootNode() as ShadowRoot).host ?? null);
  const chainOf = (element: Element) => {
    const chain: number[] = [];
    for (let current: Element | null = element; current && chain.length <= maxAncestors; current = above(current)) {
      elements.push(current);
      chain.push(elements.length);
    }
    return chain;
  };
  // A running animation changes the opacity of `element` (or of its `pseudo`): it may be at 0 just now, as a blink is.
  const opacityMoves = (element: Element, pseudo: string | null) =>
    element.getAnimations({ subtree: true }).some((animation) => {
      const effect = animation.effect;
      return animation.playState === "running" && effect instanceof KeyframeEffect && effect.target === element && (effect.pseudoElement ?? null) === pseudo && effect.getKeyframes().some((frame) => "opacity" in frame);
    });
  const transparent = (style: CSSStyleDeclaration, element: Element, pseudo: string | null) => Number(style.opacity) === 0 && !opacityMoves(element, pseudo);
  // A length of `clip` or `clip-path: inset()`, in px of `size`; null when it can't be read.
  const length = (text: string, size: number): number | null => {
    const match = /^(-?[\d.]+)(px|%)?$/.exec(text.trim());
    if (!match) return null;
    const value = Number(match[1]);
    return match[2] === "%" ? (value * size) / 100 : value;
  };
  type Box = { left: number; top: number; right: number; bottom: number };
  const empty = (box: Box) => box.right <= box.left || box.bottom <= box.top;
  const intersect = (box: Box, by: Partial<Box>): Box => ({
    left: Math.max(box.left, by.left ?? -Infinity),
    top: Math.max(box.top, by.top ?? -Infinity),
    right: Math.min(box.right, by.right ?? Infinity),
    bottom: Math.min(box.bottom, by.bottom ?? Infinity),
  });
  /** Whether `target` (or its `pseudo`) is drawn: shown, not transparent and not clipped away, through each ancestor. */
  const drawn = (target: Element, pseudo: string | null): Omit<EndThing, "chain"> => {
    const own = getComputedStyle(target, pseudo);
    if (own.visibility !== "visible") return { visible: false, hiddenBy: "visibility" };
    const boxes = Array.from(target.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
    if (boxes.length === 0) return { visible: false, hiddenBy: "no-box" };
    let box: Box = { left: Math.min(...boxes.map((rect) => rect.left)), top: Math.min(...boxes.map((rect) => rect.top)), right: Math.max(...boxes.map((rect) => rect.right)), bottom: Math.max(...boxes.map((rect) => rect.bottom)) };
    if (box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) return { visible: false, hiddenBy: "outside-page" };
    if (pseudo && transparent(own, target, pseudo)) return { visible: false, hiddenBy: "opacity" };
    let clipUnread = false;
    // Whose overflow clips the next ancestor up: an absolutely placed box escapes static ancestors, a fixed one all of them.
    let placed: "flow" | "absolute" | "fixed" = "flow";
    for (let element: Element | null = target; element; element = above(element)) {
      const style = getComputedStyle(element);
      if (transparent(style, element, null)) return { visible: false, hiddenBy: "opacity" };
      const rect = element.getBoundingClientRect();
      const first = element === target;
      const clipsHere = !first && (placed === "flow" || (placed === "absolute" && style.position !== "static"));
      // Overflow clips on a box that holds blocks (not on an inline or a `display: contents` one), and the
      // page's own overflow is its scrolling, which the check above covers.
      const holdsBlocks = style.display !== "inline" && style.display !== "contents";
      if (clipsHere && holdsBlocks && element !== document.documentElement && element !== document.body) {
        const hides = (overflow: string) => overflow === "hidden" || overflow === "clip";
        // A scroll box shows what is scrolled into it, unless it has no room at all.
        const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
        if ((hides(style.overflowX) || scrolls(style.overflowX)) && element.clientWidth === 0) return { visible: false, hiddenBy: "clip" };
        if ((hides(style.overflowY) || scrolls(style.overflowY)) && element.clientHeight === 0) return { visible: false, hiddenBy: "clip" };
        // The padding box, which is where overflow clips.
        const left = rect.left + element.clientLeft;
        const top = rect.top + element.clientTop;
        if (hides(style.overflowX)) box = intersect(box, { left, right: left + element.clientWidth });
        if (hides(style.overflowY)) box = intersect(box, { top, bottom: top + element.clientHeight });
      }
      if (first || clipsHere) placed = style.position === "fixed" ? "fixed" : style.position === "absolute" ? "absolute" : "flow";
      // `clip` (on an absolutely placed box) and `clip-path` clip the element and all it holds.
      if ((style.position === "absolute" || style.position === "fixed") && style.clip !== "auto" && style.clip !== "") {
        const parts = /^rect\((.*)\)$/.exec(style.clip)?.[1]?.split(/,\s*|\s+/);
        const edge = (index: number, size: number) => (parts?.[index] === "auto" ? null : length(parts?.[index] ?? "", size));
        if (parts?.length === 4) {
          const [top, right, bottom, left] = [edge(0, rect.height), edge(1, rect.width), edge(2, rect.height), edge(3, rect.width)];
          box = intersect(box, { top: rect.top + (top ?? 0), right: rect.left + (right ?? rect.width), bottom: rect.top + (bottom ?? rect.height), left: rect.left + (left ?? 0) });
        } else clipUnread = true;
      }
      if (style.clipPath !== "none" && style.clipPath !== "") {
        const inset = /^inset\(([^)]*?)(?:\s+round\b[^)]*)?\)$/.exec(style.clipPath)?.[1]?.trim().split(/\s+/);
        const values = inset?.map((part, index) => length(part, index % 2 === 0 ? rect.height : rect.width));
        if (values && values.length >= 1 && values.length <= 4 && values.every((value) => value !== null)) {
          const [top, right = top, bottom = top, left = right] = values as number[];
          box = intersect(box, { top: rect.top + top!, right: rect.right - right!, bottom: rect.bottom - bottom!, left: rect.left + left! });
        } else clipUnread = true;
      }
      if (empty(box)) return { visible: false, hiddenBy: "clip" };
    }
    return clipUnread ? { visible: true, clipUnread: true } : { visible: true };
  };
  const ended = animations.map((animation, index) => {
    const effect = animation.effect as KeyframeEffect | null;
    const target = effect?.target ?? null;
    const now = animation.currentTime === null ? null : Number(animation.currentTime);
    const stillRunning = animation.playState === "running" && now !== null && now !== startTimes[index];
    return target ? { chain: chainOf(target), ...drawn(target, effect?.pseudoElement ?? null), stillRunning } : { chain: [], visible: false, hiddenBy: "no-box", stillRunning };
  });
  const marqueeFacts: EndThing[] = marquees.map((marquee) => ({ chain: chainOf(marquee), ...drawn(marquee, null) }));
  return [JSON.stringify({ animations: ended, marquees: marqueeFacts }), ...elements];
}

/** An in-page function as sent, with a `__name` that does nothing for a loader that keeps names (see colors.ts). */
const sourceOf = (fn: (...args: never[]) => unknown) => `function (...args) { const __name = (target) => target; return (${fn.toString()}).apply(this, args); }`;
const START_SOURCE = sourceOf(startRead);
const POSITIONS_SOURCE = sourceOf(marqueePositions);
const END_SOURCE = sourceOf(endRead);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** Whitespace collapsed, cut at 80 characters, then scrubbed. */
function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return scrubText(flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT)}…` : flat);
}

/** The items of an array a page function returned, by index. */
async function itemsOf(cdp: CDPSession, objectId: string): Promise<Map<number, { value?: unknown; objectId?: string }>> {
  const { result } = await cdp.send("Runtime.getProperties", { objectId, ownProperties: true });
  return new Map(result.flatMap((item) => (/^\d+$/.test(item.name) && item.value ? [[Number(item.name), item.value] as const] : [])));
}

/** The section of `key` (or of the page, when absent) in the tree, and the controls shown there. */
export function motionSection(snapshot: A11ySnapshot, key: string | undefined): MotionSection {
  let section: string | undefined;
  for (let current: string | undefined = key; current; current = snapshot.nodes[current]?.parent) {
    const node = snapshot.nodes[current]!;
    if (current !== snapshot.rootKey && (SECTION_TAGS.has(node.dom?.tag ?? "") || SECTION_ROLES.has(node.role))) {
      section = current;
      break;
    }
  }
  const scope = section ?? snapshot.rootKey;
  const controls = snapshot.order.filter((inner) => CONTROL_ROLES.has(snapshot.nodes[inner]!.role) && visible(snapshot, inner) && isWithin(snapshot, inner, scope)).length;
  if (!section) return { section: "body", controls };
  const node = snapshot.nodes[section]!;
  // A sectioning tag, or the role: never the tag of another element, which the page names.
  return { section: SECTION_TAGS.has(node.dom?.tag ?? "") ? node.dom!.tag : `role=${node.role}`, controls };
}

/** One read of the tree during the watch, with its DOM node index. */
interface TreeRead {
  atMs: number;
  snapshot: A11ySnapshot;
  keyForBackendId: Map<number, string>;
  backendIdForKey: Map<string, number>;
}

/** A node's identity across reads: its DOM node, or its key when it has none (a node in a frame). */
const identityOf = (read: TreeRead, key: string) => {
  const backendId = read.backendIdForKey.get(key);
  return backendId === undefined ? `key:${key}` : `dom:${backendId}`;
};

/**
 * Each node (not text itself) by identity: its key and its own content, which is its text children's
 * texts and its other children's identities, in order. O(nodes) per read.
 */
function contentsOf(read: TreeRead): Map<string, { key: string; own: string }> {
  const out = new Map<string, { key: string; own: string }>();
  for (const key of read.snapshot.order) {
    const node = read.snapshot.nodes[key]!;
    if (node.role === "StaticText") continue;
    const own = node.children.map((child) => {
      const inner = read.snapshot.nodes[child];
      return inner?.role === "StaticText" ? `"${inner.name}"` : identityOf(read, child);
    });
    out.set(identityOf(read, key), { key, own: own.join("\u0000") });
  }
  return out;
}

interface ChangedRegion {
  id: string;
  beforeKey: string;
  afterKey: string;
}

/**
 * The regions whose text changed from `before` to `after`: the nodes that are the same DOM node in
 * both, whose own content changed, and whose text, all they hold included, is different. A node whose
 * key moved because an identical text elsewhere changed keeps its DOM node and its text, so it isn't one.
 */
function changedRegions(before: { read: TreeRead; contents: Map<string, { key: string; own: string }> }, after: { read: TreeRead; contents: Map<string, { key: string; own: string }> }): ChangedRegion[] {
  const out: ChangedRegion[] = [];
  for (const [id, now] of after.contents) {
    const then = before.contents.get(id);
    if (!then || then.own === now.own) continue;
    if (subtreeText(before.read.snapshot, then.key) === subtreeText(after.read.snapshot, now.key)) continue;
    out.push({ id, beforeKey: then.key, afterKey: now.key });
  }
  return out;
}

interface RegionTrack {
  key: string;
  changedInReads: number[];
  changedAtMs: number[];
  texts: string[];
  visible: boolean;
  /** The last read in which it changed, for its role, name and section. */
  snapshot: A11ySnapshot;
}

/** Lists, per region, the reads in which its text differed from the read before. */
function trackRegions(reads: TreeRead[]): RegionTrack[] {
  const tracks = new Map<string, RegionTrack>();
  const indexed = reads.map((read) => ({ read, contents: contentsOf(read) }));
  for (let index = 1; index < indexed.length; index++) {
    const before = indexed[index - 1]!;
    const after = indexed[index]!;
    for (const { id, beforeKey, afterKey } of changedRegions(before, after)) {
      const track = tracks.get(id) ?? { key: afterKey, changedInReads: [], changedAtMs: [], texts: [cut(subtreeText(before.read.snapshot, beforeKey))], visible: false, snapshot: after.read.snapshot };
      track.changedInReads.push(index);
      track.changedAtMs.push(after.read.atMs);
      const now = cut(subtreeText(after.read.snapshot, afterKey));
      if (track.texts.length < MAX_TEXTS && track.texts.at(-1) !== now) track.texts.push(now);
      track.key = afterKey;
      track.visible = visible(after.read.snapshot, afterKey);
      track.snapshot = after.read.snapshot;
      tracks.set(id, track);
    }
  }
  return [...tracks.values()];
}

/**
 * Watches the view for `windowMs` with no input and returns what moved or updated by itself, with no
 * evidence yet, and the tree at the end. The CDP objects it held are released whatever happens.
 */
export async function watchMotion(page: Page, options: MotionOptions = {}): Promise<{ probe: MotionWatchProbe; tree: CapturedTree }> {
  const windowMs = options.windowMs ?? MOTION_WINDOW_MS;
  const every = options.readEveryMs ?? MOTION_READ_EVERY_MS;
  const cdp = await cdpSession(page);
  const group = `vedilo-motion-${Math.random().toString(36).slice(2)}`;
  try {
    let tree = await captureTree(page);
    const started = Date.now();
    const settings = { longerThanMs: MOTION_LONGER_THAN_MS, maxAnimations: MAX_MOTION_ANIMATIONS, maxMarquees: MAX_MOTION_MARQUEES, maxProperties: MAX_PROPERTIES };
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression: `(${START_SOURCE})(${JSON.stringify(settings)})`, objectGroup: group, returnByValue: false });
    if (exceptionDetails || !result.objectId) throw new Error(`the motion watch failed in the page: ${exceptionDetails?.exception?.description ?? exceptionDetails?.text ?? "no result"}`);
    const startItems = await itemsOf(cdp, result.objectId);
    const start = JSON.parse(String(startItems.get(0)?.value ?? "null")) as StartRead | null;
    const animationsId = startItems.get(1)?.objectId;
    const marqueesId = startItems.get(2)?.objectId;
    if (!start || !animationsId || !marqueesId) throw new Error("the motion watch failed in the page: no start read");

    const call = async (source: string, args: unknown[]): Promise<{ objectId?: string; value?: unknown }> => {
      const called = await cdp.send("Runtime.callFunctionOn", {
        functionDeclaration: source,
        objectId: animationsId,
        arguments: args.map((arg) => (typeof arg === "object" && arg !== null && "objectId" in arg ? (arg as { objectId: string }) : { value: arg })),
        objectGroup: group,
        returnByValue: source === POSITIONS_SOURCE,
      });
      if (called.exceptionDetails) throw new Error(`the motion watch failed in the page: ${called.exceptionDetails.exception?.description ?? called.exceptionDetails.text}`);
      return called.result;
    };
    const positions = async () => (start.marquees > 0 ? ((await call(POSITIONS_SOURCE, [{ objectId: marqueesId }])).value as string[]) : []);

    const reads: TreeRead[] = [{ atMs: 0, ...tree }];
    const placed: { atMs: number; at: string[] }[] = [{ atMs: 0, at: await positions() }];
    for (let at = every; at < windowMs + every; at += every) {
      const due = Math.min(at, windowMs);
      await sleep(started + due - Date.now());
      const atMs = Date.now() - started;
      tree = await captureTree(page);
      reads.push({ atMs, ...tree });
      placed.push({ atMs, at: await positions() });
    }

    const ended = await call(END_SOURCE, [{ objectId: animationsId }, { objectId: marqueesId }, start.animations.map((animation) => animation.currentTime), MAX_ANCESTORS]);
    if (!ended.objectId) throw new Error("the motion watch failed in the page: no end read");
    const windowEnd = Date.now() - started;
    const endItems = await itemsOf(cdp, ended.objectId);
    const end = JSON.parse(String(endItems.get(0)?.value ?? "null")) as { animations: (EndThing & { stillRunning: boolean })[]; marquees: EndThing[] } | null;
    if (!end) throw new Error("the motion watch failed in the page: no end read");

    // Each element number to its tree key, in the last read, when it is in the tree.
    const keys = new Map<number, string>();
    await Promise.all(
      [...endItems].map(async ([number, object]) => {
        if (number === 0 || !object.objectId) return;
        const described = await cdp.send("DOM.describeNode", { objectId: object.objectId }).catch(() => null);
        const key = described ? tree.keyForBackendId.get(described.node.backendNodeId) : undefined;
        if (key !== undefined) keys.set(number, key);
      }),
    );
    const keyOf = (chain: number[]) => chain.map((number) => keys.get(number)).find((key) => key !== undefined);
    const last = tree.snapshot;
    const keyed = (key: string | undefined) => (key === undefined ? {} : { key });

    const drawnFacts = (thing: EndThing) => ({ visible: thing.visible, ...(thing.hiddenBy ? { hiddenBy: thing.hiddenBy } : {}), ...(thing.clipUnread ? { clipUnread: true as const } : {}) });

    const animations: MotionAnimation[] = start.animations.map(({ currentTime: _, ...facts }, index) => {
      const later = end.animations[index]!;
      const key = keyOf(later.chain);
      return {
        ...keyed(key),
        ...facts,
        name: cut(facts.name),
        properties: facts.properties.map(scrubText),
        ...drawnFacts(later),
        stillRunning: later.stillRunning,
        ...motionSection(last, key),
      };
    });

    const final = placed.at(-1)!;
    const marquees: MotionMarquee[] = end.marquees.map((marquee, index) => {
      const key = keyOf(marquee.chain);
      const at = placed.map((entry) => entry.at[index]);
      const recent = placed.filter((entry) => entry.atMs >= final.atMs - MARQUEE_MOVING_WITHIN_MS && entry !== final);
      return {
        ...keyed(key),
        ...drawnFacts(marquee),
        moving: recent.some((entry) => entry.at[index] !== final.at[index]),
        moved: at.some((position) => position !== at[0]),
        ...motionSection(last, key),
      };
    });

    const tracked = trackRegions(reads);
    const regions: MotionRegion[] = tracked.slice(0, MAX_MOTION_REGIONS).map((track) => {
      const node = track.snapshot.nodes[track.key]!;
      return {
        key: track.key,
        role: node.role,
        name: cut(node.name),
        changes: track.changedInReads.length,
        changedInReads: track.changedInReads,
        changedAtMs: track.changedAtMs,
        texts: track.texts,
        visible: track.visible,
        ...motionSection(track.snapshot, track.key === track.snapshot.rootKey ? undefined : track.key),
      };
    });

    const probe: MotionWatchProbe = {
      kind: "motion-watch",
      windowMs: windowEnd,
      reads: reads.length,
      animations,
      animationsNotRead: start.animationsNotRead,
      marquees,
      marqueesNotRead: start.marqueesNotRead,
      regions,
      regionsNotRead: Math.max(0, tracked.length - MAX_MOTION_REGIONS),
      evidence: [],
    };
    return { probe, tree };
  } finally {
    await release(cdp, group);
  }
}

/**
 * The motion-watch plan probe: watches the view for 5.5 s with no input. The probe's result is the
 * step's evidence, with the tree at the end.
 */
export async function observeMotion(page: Page, context: ObserveContext, options: MotionOptions = {}): Promise<Observed> {
  const { probe, tree } = await watchMotion(page, options);
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const { evidence: _, ...record } = probe;
  probe.evidence = [await context.evidence.putJson("tree_diff", `${prefix}-motion.json`, record)];
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), ...probe.evidence];
  const browser = { after: tree.snapshot, probes: [probe], evidence };
  return { observation: stepObservation(context, stepId, "watch the view for 5.5 s with no input", browser), tree };
}
