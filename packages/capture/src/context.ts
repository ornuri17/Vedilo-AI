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
// The in-page part is listeners on window (focus, submit and keydown, in the capture phase, so
// they run before the page's own, and focusin, in the bubble phase, so it runs after them) that only
// push to a log held by the probe through a remote object: no global is set, nothing is dispatched,
// and the page's own handlers run as before. A page that loads a new document loses the log; the
// Playwright-side part still records the navigation. The keydown entries say where focus was as each
// key went down, so a press's window starts at its key and the window before it can be closed there
// (decision #207). The focusin entries are the elements that still had focus once the page's handlers
// for focus landing there had run, once each keydown's dispatch was over: where a key's own move put
// focus, whatever a keydown handler did before it or a timer does after (decision #219).

import type { Page, Request } from "playwright";
import type { ContextChange } from "@vedilo/shared";
import { cdpSession, release, resolveNodes } from "./cdp.ts";
import { focusedBackendId } from "./focus.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

const INSTALL = `(() => {
  const log = { focus: [], submits: 0, keys: [], held: [] };
  log.active = () => { const element = document.activeElement; return element && element !== document.body ? element : null; };
  // Whether focus is inside a frame (iframe, object or embed): its document gets the keys, not this one.
  log.inFrame = () => { const element = log.active(); return Boolean(element && ("contentWindow" in element || element.localName === "embed")); };
  const onFocus = (event) => { if (event.target && event.target.nodeType === 1) log.focus.push(event.target); };
  const onSubmit = () => { log.submits += 1; };
  const onKey = (event) => { log.keys.push({ at: log.focus.length, held: log.held.length, active: log.active(), event }); };
  const onFocusIn = (event) => {
    if (!event.target || event.target !== log.active()) return;
    const key = log.keys.at(-1);
    if (key && key.event.eventPhase !== 0) key.during = event.target; // a keydown handler's move, before the key's own
    else log.held.push(event.target);
  };
  window.addEventListener("focus", onFocus, true);
  window.addEventListener("submit", onSubmit, true);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("focusin", onFocusIn);
  log.stop = () => {
    window.removeEventListener("focus", onFocus, true);
    window.removeEventListener("submit", onSubmit, true);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("focusin", onFocusIn);
  };
  return log;
})()`;

const COUNTS = "function () { return [this.focus.length, this.submits]; }";

// The log's counts, the focused element (null for the document) and whether focus is inside a
// frame, read at one moment.
const MARK = "function () { return [this.focus.length, this.submits, this.keys.length, this.active(), this.inFrame()]; }";

// Closes a window. arguments: the mark's focus and key counts, the element focus is to be on (or
// null), and whether the key itself moves focus: then focus is to be where it first went after the
// key went down (after the mark when the top document didn't get the key, as when focus was inside
// a frame). Returns [from, now, ...the mark's counts and focused element]: from is null when focus
// didn't move, now is null when focus is on the document, and the rest, read at the same moment,
// is where this window ends and the next one starts.
const WINDOW = `function (focusAt, keysAt, landed, keyMoves) {
  const key = this.keys[keysAt];
  const from = (keyMoves && this.focus[key ? key.at : focusAt]) || landed;
  let now = document.activeElement;
  if (now === document.body || now === document.documentElement) now = null;
  const moved = Boolean(from) && now !== from && !(now && from.contains(now));
  return [moved ? from : null, now, this.focus.length, this.submits, this.keys.length, this.active(), this.inFrame()];
}`;

// arguments: the mark's key count and the element focus was on at the mark (or null). Returns null
// when the top document got no key since the mark, else [moved, focused]: whether focus was off
// that element when the key went down, and where it was (null for the document).
const KEY_DOWN = `function (keysAt, expected) {
  const key = this.keys[keysAt];
  if (!key) return null;
  const moved = key.active !== expected && !(key.active && expected && expected.contains(key.active));
  return [moved, key.active];
}`;

// arguments: the mark's key count. Returns null when the top document got no key since the mark,
// else [held]: the element the first key after the mark put focus on (null for none). That is the
// first element that still had focus once the page handled focus landing there, after the keydown's
// dispatch was over (its phase is back to none): the key's own move comes only then, so a move a
// keydown handler made, wherever it is registered and whether or not it stopped the event, is not
// it. A keydown whose default the page prevented makes no move of its own: then it is where the
// page's keydown handlers last put focus (null when they put it nowhere).
const HELD = `function (keysAt) {
  const key = this.keys[keysAt];
  if (!key) return null;
  return [(key.event.defaultPrevented ? key.during : this.held[key.held]) ?? null];
}`;

// arguments: the mark's focus and key counts, and whether focus was inside a frame at the mark.
// Returns whether a key pressed since the mark never reached the page: no trusted keydown came to
// the top document and no element got focus since, and focus was inside no frame, neither at the
// mark nor now (decision #223). A frame's document gets the keys instead, and a Tab from a frame's
// last element out to the browser's own UI leaves no trace in the top document.
const KEY_LOST = `function (focusAt, keysAt, fromFrame) {
  if (fromFrame || this.inFrame()) return false;
  return this.focus.length === focusAt && !this.keys.slice(keysAt).some((key) => key.event.isTrusted);
}`;

export interface WatchMark {
  url: string;
  navigations: number;
  posts: number;
  popups: number;
  focus: number;
  submits: number;
  /** Keys the top document got (keydown events), and the focused element's backend id (null for the document), at the mark. */
  keys: number;
  active: number | null;
  /** Whether focus was inside a frame at the mark: then the top document can't tell whether a key reached the page. */
  inFrame: boolean;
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
   * itself moves focus (Tab, an arrow in a radio group): then focus is to stay where it first went
   * after the key went down, so a focus move between the mark and the key is not taken for the key's.
   */
  since(mark: WatchMark, landed: number | null, keyMoves?: boolean): Promise<RawContextChange | undefined>;
  /**
   * `since`, and also the mark where this window ends, read at the same moment as the focus check:
   * passed to the next press as its mark, it leaves no time between the two windows. No end mark
   * when the document went away or the in-page log couldn't be read.
   */
  close(mark: WatchMark, landed: number | null, keyMoves?: boolean): Promise<{ change?: RawContextChange; end?: WatchMark }>;
  /**
   * Where focus was when the first key after `mark` went down, and whether it had moved off the
   * mark's focused element (or out of it) by then: a focus move made between a window's end and the
   * next press. Undefined when the top document got no key since the mark (focus was inside a frame,
   * or the document went away) or there is no in-page log.
   */
  keyDown(mark: WatchMark): Promise<{ moved: boolean; focused: number | null } | undefined>;
  /**
   * The element the first key after `mark` put focus on: the first one that still had focus once
   * the page's own handlers for focus landing there (focus and focusin) had run. A move those
   * handlers make at once is the key's, so focus is where it went; a move made later (a timer, even
   * of 0 ms, or a keyup handler) is not, whenever it comes. Nor is a move a keydown handler makes
   * before the key's own: the key moves on from there. When the page prevented the keydown's
   * default, the key made no move, and it is where the keydown handlers last put focus. Undefined when no element held focus (focus went to the
   * document or into a frame), the top document got no key since the mark, the page stopped the
   * focusin, or there is no in-page log: then only a read of the focused element can tell.
   */
  heldAfterKey(mark: WatchMark): Promise<number | undefined>;
  /**
   * Whether the key pressed since `mark` never reached the page. Chromium drops a key press made
   * while the page opens a window (decision #223): the page gets neither its keydown nor its move.
   * False when the in-page log can't tell: no log, a new document, or focus inside a frame at the
   * mark or now.
   */
  keyLost(mark: WatchMark): Promise<boolean>;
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
  const group = `vedilo-context-${Math.random().toString(36).slice(2)}`;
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
  const backendIdOf = async (objectId: string): Promise<number> => {
    const { node } = await cdp.send("DOM.describeNode", { objectId });
    return node.backendNodeId;
  };
  type LogValue = number | boolean | null;
  // Calls `fn` on the log and reads the array it returns, elements as backend ids. An argument
  // `{ node }` is passed as that element (null as null). "gone" when an element argument went away;
  // null when `fn` returns null or there is no log. Throws when the document went away.
  const callLog = async (fn: string, args: ({ value: unknown } | { node: number | null })[] = []): Promise<LogValue[] | null | "gone"> => {
    if (!log) return null;
    const call = `vedilo-log-${Math.random().toString(36).slice(2)}`;
    try {
      const passed: ({ value: unknown } | { objectId: string })[] = [];
      for (const arg of args) {
        if ("value" in arg || arg.node === null) {
          passed.push("value" in arg ? arg : { value: null });
          continue;
        }
        const [objectId] = await resolveNodes(cdp, [arg.node], call);
        if (!objectId) return "gone";
        passed.push({ objectId });
      }
      const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: fn, objectId: log, arguments: passed, objectGroup: call });
      if (!result.objectId || result.subtype === "null") return null;
      const { result: parts } = await cdp.send("Runtime.getProperties", { objectId: result.objectId, ownProperties: true });
      const items = parts.filter((part) => /^\d+$/.test(part.name)).sort((a, b) => Number(a.name) - Number(b.name));
      return await Promise.all(items.map(async ({ value }) => (value?.objectId ? backendIdOf(value.objectId) : ((value?.value ?? null) as LogValue))));
    } finally {
      await release(cdp, call);
    }
  };
  const markOf = (focus: number, submits: number, keys: number, active: number | null, inFrame = false): WatchMark => ({
    url: page.url(),
    navigations: navigations.length,
    posts: navigations.filter((entry) => entry.post).length,
    popups: opened(),
    focus,
    submits,
    keys,
    active,
    inFrame,
  });
  const mark = async (): Promise<WatchMark> => {
    const read = log ? await callLog(MARK).catch(() => null) : await counts();
    if (Array.isArray(read) && read.length === 5) return markOf(...(read as [number, number, number, number | null, boolean]));
    return markOf(0, 0, 0, await focusedBackendId(page).catch(() => null));
  };
  const close: ContextWatch["close"] = async (mark, landed, keyMoves = true) => {
    const change: RawContextChange = {};
    const requested = navigations.slice(mark.navigations);
    const url = page.url();
    if (requested.length > 0 || url !== mark.url) {
      const origins = requested.length > 0 ? requested.map((entry) => entry.origin) : [originOf(url)];
      change.url = { sameOrigin: origins.every((origin) => origin === originOf(mark.url)), newDocument: requested.length > 0 };
    }
    let end: WatchMark | undefined;
    let submits: number | undefined;
    if (requested.length === 0) {
      if (!log) await counts();
      else {
        try {
          const args = (target: number | null, moves: boolean) => [{ value: mark.focus }, { value: mark.keys }, { node: target }, { value: moves }];
          let read = await callLog(WINDOW, args(landed, keyMoves));
          if (read === "gone") read = await callLog(WINDOW, args(null, false)); // the landed element went away: no focus move to record
          if (Array.isArray(read)) {
            const [from, now, focus, submitted, keys, active, inFrame] = read as [number | null, number | null, number, number, number, number | null, boolean];
            if (from !== null) change.focus = { from, to: now };
            submits = submitted;
            end = markOf(focus, submitted, keys, active, inFrame);
          }
        } catch {
          // a new document: the log went with the old one
        }
      }
    }
    if (opened() > mark.popups) change.newPages = opened() - mark.popups;
    if (requested.some((entry) => entry.post) || (submits !== undefined && submits > mark.submits)) change.submitted = true;
    return { ...(Object.keys(change).length > 0 ? { change } : {}), ...(end ? { end } : {}) };
  };
  let alone: Promise<boolean> | undefined;

  return {
    inPage: log !== undefined,
    mark,
    navigatedSince(mark) {
      return navigations.length > mark.navigations;
    },
    close,
    async since(mark, landed, keyMoves = true) {
      return (await close(mark, landed, keyMoves)).change;
    },
    async keyDown(mark) {
      try {
        let read = await callLog(KEY_DOWN, [{ value: mark.keys }, { node: mark.active }]);
        if (read === "gone") read = await callLog(KEY_DOWN, [{ value: mark.keys }, { node: null }]); // the element went away: focus is off it unless on the document
        if (!Array.isArray(read)) return undefined;
        const [moved, focused] = read as [boolean, number | null];
        return { moved, focused };
      } catch {
        return undefined; // a new document
      }
    },
    async heldAfterKey(mark) {
      try {
        const read = await callLog(HELD, [{ value: mark.keys }]);
        if (!Array.isArray(read) || read[0] === null) return undefined;
        return read[0] as number;
      } catch {
        return undefined; // a new document
      }
    },
    async keyLost(mark) {
      if (!log) return false;
      try {
        const { result } = await cdp.send("Runtime.callFunctionOn", { functionDeclaration: KEY_LOST, objectId: log, arguments: [{ value: mark.focus }, { value: mark.keys }, { value: mark.inFrame }], returnByValue: true });
        return result.value === true;
      } catch {
        return false; // a new document: the key reached it
      }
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
