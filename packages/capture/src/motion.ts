// The motion-watch probe (2.2.2 Pause, Stop, Hide; decision #195, wave 2 card 5, on the slot decision
// #190 made for it). It watches the view for 5.5 s and sends no input:
// - Animations: at the start, `document.getAnimations()` on the document's timeline that are running and
//   infinite, or due to end more than 5 s later. The probe holds them (a CDP object group, nothing is
//   set on the page) and reads them again at the end: still running, and is their target shown?
// - Marquees: a `<marquee>` moves in the browser's own shadow tree, which `getAnimations()` doesn't
//   list, so where its text is drawn (a Range's box) is read at each tick: did it move in the last second?
// - Text: the tree is read every 0.5 s, and each read is compared with the one before. Text that
//   changed is put on the nearest node around it that is in both reads (its key survives), and the
//   intervals in which each such region changed are counted: once may be a page that finished loading,
//   more is content that updates by itself.
// Then each thing's section (the nearest sectioning element or landmark in the tree) and the controls
// shown there are counted, which the check needs: whether a control pauses the content can't be told.
//
// Reads only: no input, no page script left behind, nothing written to the page. Only the scrubbed,
// cut facts are kept, never a source or URL. Top document only.

import type { CDPSession, Page } from "playwright";
import type { A11ySnapshot, MotionAnimation, MotionAnimationType, MotionMarquee, MotionRegion, MotionSection, MotionWatchProbe } from "@ally-ai/shared";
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
}

/**
 * Runs in the page at the end. For each animation: is it still running with its time moved on since
 * `startTimes`, and is its target shown? For each marquee: is it shown? Returns an array: the facts
 * as JSON, then the elements they number, so each can be turned into a tree key. Reads only.
 */
function endRead(animations: Animation[], marquees: Element[], startTimes: (number | null)[], maxAncestors: number): unknown[] {
  const elements: Element[] = [];
  const chainOf = (element: Element) => {
    const chain: number[] = [];
    for (let current: Element | null = element; current && chain.length <= maxAncestors; current = current.parentElement ?? ((current.getRootNode() as ShadowRoot).host ?? null)) {
      elements.push(current);
      chain.push(elements.length);
    }
    return chain;
  };
  const shown = (element: Element) => {
    if (getComputedStyle(element).visibility !== "visible") return false;
    return Array.from(element.getClientRects()).some((box) => box.width > 0 && box.height > 0 && box.right + window.scrollX > 0 && box.bottom + window.scrollY > 0);
  };
  const ended = animations.map((animation, index) => {
    const target = (animation.effect as KeyframeEffect | null)?.target ?? null;
    const now = animation.currentTime === null ? null : Number(animation.currentTime);
    const stillRunning = animation.playState === "running" && now !== null && now !== startTimes[index];
    return target ? { chain: chainOf(target), visible: shown(target), stillRunning } : { chain: [], visible: false, stillRunning };
  });
  const marqueeFacts: EndThing[] = marquees.map((marquee) => ({ chain: chainOf(marquee), visible: shown(marquee) }));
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

/** The nearest node around `key` (not text itself) that is in `other` too: one that kept its key while text inside it changed. */
function stableAround(snapshot: A11ySnapshot, key: string, other: A11ySnapshot): string {
  for (let current = snapshot.nodes[key]?.parent; current; current = snapshot.nodes[current]?.parent) {
    if (other.nodes[current] && snapshot.nodes[current]!.role !== "StaticText") return current;
  }
  return snapshot.rootKey;
}

/** The regions whose text changed from `before` to `after`, each once. */
export function changedRegions(before: A11ySnapshot, after: A11ySnapshot): string[] {
  const out = new Set<string>();
  const text = (snapshot: A11ySnapshot, key: string) => snapshot.nodes[key]!.role === "StaticText" && snapshot.nodes[key]!.name.trim() !== "";
  for (const key of after.order) if (!before.nodes[key] && text(after, key)) out.add(stableAround(after, key, before));
  for (const key of before.order) if (!after.nodes[key] && text(before, key)) out.add(stableAround(before, key, after));
  return [...out];
}

interface RegionTrack {
  key: string;
  changes: number;
  lastChangeAtMs: number;
  texts: string[];
  visible: boolean;
  /** The last read in which it changed, for its role, name and section. */
  snapshot: A11ySnapshot;
}

/** Counts, per region, the intervals in which its text changed. */
function trackRegions(reads: { atMs: number; snapshot: A11ySnapshot }[]): RegionTrack[] {
  const tracks = new Map<string, RegionTrack>();
  for (let index = 1; index < reads.length; index++) {
    const before = reads[index - 1]!.snapshot;
    const { atMs, snapshot: after } = reads[index]!;
    for (const key of changedRegions(before, after)) {
      const track = tracks.get(key) ?? { key, changes: 0, lastChangeAtMs: 0, texts: [cut(subtreeText(before, key))], visible: false, snapshot: after };
      track.changes += 1;
      track.lastChangeAtMs = atMs;
      const now = cut(subtreeText(after, key));
      if (track.texts.length < MAX_TEXTS && track.texts.at(-1) !== now) track.texts.push(now);
      track.visible = visible(after, key);
      track.snapshot = after;
      tracks.set(key, track);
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
  const group = `ally-motion-${Math.random().toString(36).slice(2)}`;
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

    const reads: { atMs: number; snapshot: A11ySnapshot }[] = [{ atMs: 0, snapshot: tree.snapshot }];
    const placed: { atMs: number; at: string[] }[] = [{ atMs: 0, at: await positions() }];
    for (let at = every; at < windowMs + every; at += every) {
      const due = Math.min(at, windowMs);
      await sleep(started + due - Date.now());
      const atMs = Date.now() - started;
      tree = await captureTree(page);
      reads.push({ atMs, snapshot: tree.snapshot });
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

    const animations: MotionAnimation[] = start.animations.map(({ currentTime: _, ...facts }, index) => {
      const later = end.animations[index]!;
      const key = keyOf(later.chain);
      return {
        ...keyed(key),
        ...facts,
        name: cut(facts.name),
        properties: facts.properties.map(scrubText),
        visible: later.visible,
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
        visible: marquee.visible,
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
        changes: track.changes,
        lastChangeAtMs: track.lastChangeAtMs,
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
