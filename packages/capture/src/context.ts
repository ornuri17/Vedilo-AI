// The change-of-context watch (decision #96, 3.2.1 and 3.2.2): what a key press, or focus landing on
// an element, changed besides the page's content. It records, from a mark taken before the press:
// - the top page's URL changed, and whether a new document was requested (a navigation request of
//   the main frame) or the page changed the URL itself (a fragment, the history API);
// - a new page or popup opened (Playwright's popup event; the watch closes each one);
// - focus moved without a key press: the element focus is to be on (for Tab or an arrow in a radio
//   group, the first element focused after the mark; for a key that changes a control, the control)
//   no longer has it, and the element that has it isn't inside that one;
// - a form was submitted: a submit event, or a navigation of the main frame that posts.
//
// A change the document survives (anything but a new document) counts as the press's only when it
// can be tied to it (decision #96, review of PR #189): a page timer can move focus or open a popup
// while the probe is at a stop. The probe makes the same press again from where it started and
// keeps the change only when it happens again (`recurred`), and once per probe it waits with no key
// pressed to see whether the page changes the context by itself (`actsAlone`). A one-shot timer
// doesn't fire twice, and a repeating one fires in the wait.
//
// The in-page part is two listeners on window (focus and submit, in the capture phase, so they run
// before the page's own) that only push to a log held by the probe through a remote object: no
// global is set, nothing is dispatched, and the page's own handlers run as before. A page that loads
// a new document loses the log; the Playwright-side part still records the navigation.

import type { Page, Request } from "playwright";
import type { ContextChange } from "@ally-ai/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { focusedBackendId } from "./focus.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

const INSTALL = `(() => {
  const log = { focus: [], submits: 0 };
  const onFocus = (event) => { if (event.target && event.target.nodeType === 1) log.focus.push(event.target); };
  const onSubmit = () => { log.submits += 1; };
  window.addEventListener("focus", onFocus, true);
  window.addEventListener("submit", onSubmit, true);
  log.stop = () => { window.removeEventListener("focus", onFocus, true); window.removeEventListener("submit", onSubmit, true); };
  return log;
})()`;

const COUNTS = "function () { return [this.focus.length, this.submits]; }";

// arguments: the focus count at the mark, the element focus is to be on (or null), and whether the
// key itself moves focus: then focus is to be where it first went after the mark. Returns null when
// focus didn't move, else [from, to] (to is null when focus is on the document).
const MOVED = `function (start, landed, keyMoves) {
  const from = (keyMoves && this.focus[start]) || landed;
  if (!from) return null;
  let now = document.activeElement;
  if (now === document.body || now === document.documentElement) now = null;
  if (now === from || (now && from.contains(now))) return null;
  return [from, now];
}`;

export interface WatchMark {
  url: string;
  navigations: number;
  posts: number;
  popups: number;
  focus: number;
  submits: number;
}

/** A change before its element ids are turned into keys: backend DOM node ids, null for the document. */
export interface RawContextChange {
  url?: { sameOrigin: boolean; newDocument: boolean };
  newPages?: number;
  focus?: { from: number; to: number | null };
  submitted?: true;
}

export interface ContextWatch {
  /** False when the in-page listeners couldn't be put on the page: focus moves inside a press and submits aren't seen. */
  readonly inPage: boolean;
  /** Call right before the key press. */
  mark(): Promise<WatchMark>;
  /** Whether a navigation of the main frame was requested since `mark`: a new document is on its way. */
  navigatedSince(mark: WatchMark): boolean;
  /**
   * What changed since `mark`. `landed` is the element focus is to stay on: the one focused right
   * after the press (null for the document), or the control a key changed. `keyMoves` says the key
   * itself moves focus (Tab, an arrow in a radio group): then focus is to stay where it first went.
   */
  since(mark: WatchMark, landed: number | null, keyMoves?: boolean): Promise<RawContextChange | undefined>;
  /**
   * Whether the page changed the context by itself in `ms` with no key pressed: a focus event, a
   * popup, a submit, a navigation or a new URL. It waits on the first call only; later calls give
   * the first answer. `expected` is the element focus was put on for the press to be made again
   * (null for the document): focus that isn't on it when the wait starts or ends moved by itself
   * too, also when the page only focused again an element that already had focus, which fires no
   * focus event.
   */
  actsAlone(ms: number, expected: number | null): Promise<boolean>;
  stop(): Promise<void>;
}

/**
 * Whether a change is made again before it counts: one that moved focus, opened a page or submitted
 * a form, with no new document. A URL changed in place counts for nothing on its own (the checks
 * are inconclusive on it), and can't change again to a URL it already has.
 */
export function needsReplay(change: RawContextChange): boolean {
  return !change.url?.newDocument && Boolean(change.focus || change.newPages || change.submitted);
}

/** Whether `again` repeats `first`: focus moved again from the same element, a page opened again, a form was submitted again. */
export function recurred(first: RawContextChange, again: RawContextChange | undefined): boolean {
  if (!again) return false;
  if (first.focus && again.focus?.from !== first.focus.from) return false;
  if (first.newPages && !again.newPages) return false;
  if (first.submitted && !again.submitted) return false;
  return true;
}

/**
 * dwellMs: how long, at least, a probe watches after focus lands or a key is pressed, so that a
 * change a focus or change handler makes a moment later (a timeout of up to 200 ms) is seen on the
 * element that made it. idleMs: the wait with no key pressed, longer than the period of a
 * repeating timer (up to 2 s) so that it fires in it.
 */
export const CONTEXT_TIMING = { dwellMs: 250, idleMs: 2500 } as const;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** Starts watching `page`. Stop it with `stop()`, also when the probe throws. */
export async function watchContext(page: Page): Promise<ContextWatch> {
  const cdp = await cdpSession(page);
  const group = `ally-context-${Math.random().toString(36).slice(2)}`;
  let log: string | undefined;
  try {
    const { result, exceptionDetails } = await cdp.send("Runtime.evaluate", { expression: INSTALL, objectGroup: group });
    if (!exceptionDetails) log = result.objectId;
  } catch {
    log = undefined;
  }
  const navigations: { origin: string; post: boolean }[] = [];
  // Pages opened, counted two ways. Playwright's popup event closes each one, but it can come
  // hundreds of milliseconds after window.open on a busy machine. The page's own Page.windowOpen
  // event comes on this session before the reply to any call made after window.open ran, so a
  // count read after a call to the page (`counts`) includes every page opened before it.
  let popups = 0;
  let windowOpens = 0;
  const opened = () => Math.max(popups, windowOpens);
  const onRequest = (request: Request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push({ origin: originOf(request.url()), post: request.method() === "POST" });
  };
  const onPopup = (popup: Page) => {
    popups += 1;
    popup.close().catch(() => undefined);
  };
  const onWindowOpen = () => {
    windowOpens += 1;
  };
  page.on("request", onRequest);
  page.on("popup", onPopup);
  cdp.on("Page.windowOpen", onWindowOpen);
  await cdp.send("Page.enable").catch(() => undefined);

  // The log's counts, after a call to the page that also brings in every event sent before it.
  const counts = async (): Promise<[number, number] | null> => {
    if (!log) {
      await cdp.send("Runtime.evaluate", { expression: "0" }).catch(() => undefined);
      return null;
    }
    try {
      const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: COUNTS, objectId: log, returnByValue: true });
      return result.value as [number, number];
    } catch {
      return null; // a new document: the log went with the old one
    }
  };
  const backendIdOf = async (objectId: string | undefined): Promise<number | null> => {
    if (!objectId) return null;
    const { node } = await cdp.send("DOM.describeNode", { objectId });
    return node.backendNodeId;
  };
  const focusMoved = async (start: number, landed: number | null, keyMoves: boolean): Promise<{ from: number; to: number | null } | undefined> => {
    if (!log) return undefined;
    const call = `ally-moved-${Math.random().toString(36).slice(2)}`;
    try {
      let landedArg: { value: null } | { objectId: string } = { value: null };
      if (landed !== null) {
        const [objectId] = await resolveNodes(cdp, [landed], call);
        if (!objectId) return undefined; // the landed element went away
        landedArg = { objectId };
      }
      const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: MOVED, objectId: log, arguments: [{ value: start }, landedArg, { value: keyMoves }], objectGroup: call });
      if (!result.objectId || result.subtype === "null") return undefined;
      const { result: parts } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
      const [from, to] = await Promise.all(["0", "1"].map((name) => backendIdOf(parts.find((part) => part.name === name)?.value?.objectId)));
      return from === null || from === undefined ? undefined : { from, to: to ?? null };
    } catch {
      return undefined; // the document went away
    } finally {
      await release(cdp, call);
    }
  };
  const mark = async (): Promise<WatchMark> => {
    const [focus, submits] = (await counts()) ?? [0, 0];
    return { url: page.url(), navigations: navigations.length, posts: navigations.filter((entry) => entry.post).length, popups: opened(), focus, submits };
  };
  let alone: Promise<boolean> | undefined;

  return {
    inPage: log !== undefined,
    mark,
    navigatedSince(mark) {
      return navigations.length > mark.navigations;
    },
    async since(mark, landed, keyMoves = true) {
      const change: RawContextChange = {};
      const requested = navigations.slice(mark.navigations);
      const url = page.url();
      if (requested.length > 0 || url !== mark.url) {
        const origins = requested.length > 0 ? requested.map((entry) => entry.origin) : [originOf(url)];
        change.url = { sameOrigin: origins.every((origin) => origin === originOf(mark.url)), newDocument: requested.length > 0 };
      }
      const now = requested.length > 0 ? null : await counts();
      if (opened() > mark.popups) change.newPages = opened() - mark.popups;
      if (requested.some((entry) => entry.post) || (now && now[1] > mark.submits)) change.submitted = true;
      if (requested.length === 0) {
        const moved = await focusMoved(mark.focus, landed, keyMoves);
        if (moved) change.focus = moved;
      }
      return Object.keys(change).length > 0 ? change : undefined;
    },
    actsAlone(ms, expected) {
      alone ??= (async () => {
        const quiet = await mark();
        const focusedFirst = await focusedBackendId(page);
        await sleep(ms);
        const [focus, submits] = (await counts()) ?? [quiet.focus, quiet.submits];
        const focusedLast = await focusedBackendId(page);
        if (focusedFirst !== expected || focusedLast !== expected) return true;
        return navigations.length > quiet.navigations || opened() > quiet.popups || focus > quiet.focus || submits > quiet.submits || page.url() !== quiet.url;
      })();
      return alone;
    },
    async stop() {
      page.off("request", onRequest);
      page.off("popup", onPopup);
      cdp.off("Page.windowOpen", onWindowOpen);
      if (log) await cdp.send("Runtime.callFunctionOn", { functionDeclaration: "function () { this.stop(); }", objectId: log }).catch(() => undefined);
      await release(cdp, group);
    },
  };
}

/**
 * Turns a raw change's element ids into keys of `tree`, capturing the tree again once when an
 * element isn't in it (the page added it since). Undefined when nothing is left: a focus move from
 * an element that isn't in the tree either.
 */
export async function contextChangeIn(page: Page, tree: CapturedTree, raw: RawContextChange): Promise<ContextChange | undefined> {
  const { focus, ...rest } = raw;
  const change: ContextChange = { ...rest };
  if (focus) {
    let current = tree;
    const missing = (id: number | null) => id !== null && !current.keyForBackendId.has(id);
    if (missing(focus.from) || missing(focus.to)) current = await captureTree(page);
    const from = current.keyForBackendId.get(focus.from);
    if (from !== undefined) change.focus = { from, to: focus.to === null ? current.snapshot.rootKey : (current.keyForBackendId.get(focus.to) ?? null) };
  }
  return Object.keys(change).length > 0 ? change : undefined;
}
