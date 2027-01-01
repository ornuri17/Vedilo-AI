// The character-keys probe (decision #197) on pages built in the test: a key that opens a search
// dialog, navigates, moves focus to a field, opens a popup or a browser alert, or shows a panel is
// reported; a shortcut that needs Ctrl or Alt, or works only when a field has focus, is not. No key
// ever reaches a field or widget, the page under test is never touched, and every fixture page runs
// without a failure or a change.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@vedilo/shared";
import { CHARACTER_KEY_DEFAULTS, CHARACTER_KEYS, MemoryEvidenceStore, observeCharacterKeys, pressCharacterKeys, type FreshPage, type ObserveContext } from "../src/index.ts";
import { PageEvents } from "../src/character-keys.ts";
import { launch, openHtml, ORIGIN } from "./helpers.ts";

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "character-keys-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/**
 * Counts, in sessionStorage (it outlives the probe's loads), every key that went down anywhere but
 * the body and every input event: the probe must leave both at 0.
 */
const SPY = `<script>
  const bump = (name) => { sessionStorage[name] = String(Number(sessionStorage[name] || 0) + 1); };
  addEventListener("keydown", (event) => { if (event.target !== document.body) bump("offBody"); }, true);
  addEventListener("input", () => bump("typed"), true);
</script>`;

interface Spied {
  open: () => Promise<FreshPage>;
  /** What the spy counted in each fresh page, read just before it was closed. */
  counts: { offBody: number; typed: number; opened: number }[];
}

type Listener = (...args: never[]) => void;
type Listen = (event: string, listener: Listener) => Page;

/**
 * `page` itself, but each popup Playwright reports reaches the probe's listener `ms` later: a
 * report as late as on a busy machine, where it came after the key's wait (card #266).
 */
function holdingPopups(page: Page, ms: number): Page {
  const late = new Map<Listener, Listener>();
  const listen = (method: "on" | "off") => (event: string, listener: Listener) => {
    const call = (page[method] as Listen).bind(page);
    if (event !== "popup") return call(event, listener);
    if (method === "on") late.set(listener, ((popup: Page) => void setTimeout(() => (listener as (popup: Page) => void)(popup), ms)) as Listener);
    return call(event, late.get(listener) ?? listener);
  };
  return new Proxy(page, {
    get(target, prop) {
      if (prop === "on" || prop === "off") return listen(prop);
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * `page` itself, but the page's own `startTimers` runs the first time the probe touches the page once
 * `ms` have passed since `from`, when the probe got the page. A probe that waits with no key until
 * the page is `ms` old reads the page then in the settle's last step or in the step after it, so a
 * timer started there counts from the end of the settle, however late the settle comes (card #276).
 */
function startingTimers(page: Page, from: number, ms: number): Page {
  let started = false;
  return new Proxy(page, {
    get(target, prop) {
      if (!started && Date.now() - from >= ms) {
        started = true;
        void target.evaluate(() => (window as unknown as { startTimers?: () => void }).startTimers?.()).catch(() => undefined);
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * `page` itself, but every focus read of the probe (`focusedBackendId`'s evaluate) is `ms` slower:
 * the time between a window's read of the page's events and the next window's start, where an event
 * once fell between two windows (card #278). In that time, after the read's answer, the page's own
 * `inGap()` runs when the page has one, so what it does is sent while the probe waits.
 */
function slowFocusReads(page: Page, ms: number): Page {
  const real = page.context();
  const context = new Proxy(real, {
    get(target, prop) {
      if (prop !== "newCDPSession") {
        const value: unknown = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async () => {
        const session = await target.newCDPSession(page);
        const send = session.send.bind(session) as (method: string, params?: { objectGroup?: string; expression?: string }) => Promise<unknown>;
        session.send = (async (method: string, params?: { objectGroup?: string; expression?: string }) => {
          const answer = await send(method, params);
          if (method === "Runtime.evaluate" && params?.objectGroup === "vedilo-focus") {
            await send("Runtime.evaluate", { expression: "globalThis.inGap && globalThis.inGap()" }).catch(() => undefined);
            await new Promise((resolve) => setTimeout(resolve, ms));
          }
          return answer;
        }) as typeof session.send;
        return session;
      };
    },
  });
  return new Proxy(page, {
    get(target, prop) {
      if (prop === "context") return () => context;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * `page` itself, but each `evaluate` the probe makes waits `ms` first: the probe's start (its check of
 * the body, before it watches the page's events) as slow as on a busy machine. Before card #284 a page
 * that left 800 ms after its load did so before a start this slow watched it, and the probe pressed a
 * key on the page it went to.
 */
function slowEvaluates(page: Page, ms: number): Page {
  return new Proxy(page, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (prop !== "evaluate") return value.bind(target);
      return async (...args: unknown[]) => {
        await new Promise((resolve) => setTimeout(resolve, ms));
        return (value as (...args: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/**
 * `page` itself, but the page's own `leave` runs the first time the probe touches the page once `ms`
 * have passed since the probe began to watch the page's requests (its `on("request")`). The page then
 * moves by itself at a time set by the probe's own watch, so in the settle or in the watch with no
 * key, before any key, however fast or slow the probe starts (card #284).
 */
function leavingOnceWatched(page: Page, ms: number): Page {
  let watchedAt: number | undefined;
  let left = false;
  return new Proxy(page, {
    get(target, prop) {
      if (!left && watchedAt !== undefined && Date.now() - watchedAt >= ms) {
        left = true;
        void target.evaluate(() => (window as unknown as { leave?: () => void }).leave?.()).catch(() => undefined);
      }
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (prop !== "on") return value.bind(target);
      return (event: string, listener: Listener) => {
        const listening = (value as Listen).call(target, event, listener);
        if (event === "request") watchedAt ??= Date.now();
        return listening;
      };
    },
  });
}

interface OpenerOptions {
  /** Each popup Playwright reports reaches the probe this late. */
  holdPopupsMs?: number;
  /** The page goes to the probe this long after its load, so the probe's settle ends this much later past the load. */
  lateMs?: number;
  /** The page's `startTimers` runs the first time the probe touches the page this long after it got it. */
  startTimersAfterMs?: number;
  /** Each focus read of the probe is this much slower (see `slowFocusReads`). */
  slowFocusMs?: number;
  /** Each `evaluate` of the probe waits this long first (see `slowEvaluates`). */
  slowEvaluateMs?: number;
  /** The page's `leave` runs this long after the probe began to watch its requests (see `leavingOnceWatched`). */
  leaveAfterWatchedMs?: number;
}

/**
 * Opens `body` (with the spy) in a context of its own each time, as the run's opener does, changed as
 * `options` say.
 */
function opener(body: string, options: OpenerOptions = {}): Spied {
  const counts: Spied["counts"] = [];
  const open = async (): Promise<FreshPage> => {
    const fresh = await openHtml(browser, `${SPY}${body}`);
    if (options.lateMs) await new Promise((resolve) => setTimeout(resolve, options.lateMs));
    let page = fresh.page;
    if (options.startTimersAfterMs !== undefined) page = startingTimers(page, Date.now(), options.startTimersAfterMs);
    if (options.holdPopupsMs !== undefined) page = holdingPopups(page, options.holdPopupsMs);
    if (options.slowFocusMs !== undefined) page = slowFocusReads(page, options.slowFocusMs);
    if (options.leaveAfterWatchedMs !== undefined) page = leavingOnceWatched(page, options.leaveAfterWatchedMs);
    if (options.slowEvaluateMs !== undefined) page = slowEvaluates(page, options.slowEvaluateMs);
    return {
      page,
      close: async () => {
        const read = await fresh.page.evaluate(() => ({ offBody: Number(sessionStorage.offBody || 0), typed: Number(sessionStorage.typed || 0) })).catch(() => ({ offBody: -1, typed: -1 }));
        counts.push({ ...read, opened: fresh.page.context().pages().length });
        await fresh.close();
      },
    };
  };
  return { open, counts };
}
const onKey = (script: string) => `<script>addEventListener("keydown", (event) => { ${script} });</script>`;
const FEW = { keys: ["a", "s", "g", "/", "x"] };

describe("character-keys on pages built in the test", () => {
  it("presses the lowercase letters, the digits and 12 punctuation keys", () => {
    expect(CHARACTER_KEYS).toHaveLength(26 + 10 + 12);
    expect(new Set(CHARACTER_KEYS).size).toBe(CHARACTER_KEYS.length);
    expect(CHARACTER_KEYS.every((key) => key.length === 1 && key === key.toLowerCase())).toBe(true);
  });

  it("reports s opening a search dialog, and keeps its name scrubbed", { timeout: 60_000 }, async () => {
    const spied = opener(`<h1>Shop</h1><dialog id="search" aria-label="Search someone@example.com"><input aria-label="Query"></dialog>
      ${onKey('if (event.key === "s" && !event.ctrlKey && !event.altKey) search.show();')}`);
    const run = await pressCharacterKeys(spied.open, FEW);
    expect(run).toMatchObject({ kind: "character-keys", stopped: "done", pressed: FEW.keys, notPressed: [], unconfirmed: [], changesAlone: false });
    expect(run.shortcuts.map((shortcut) => shortcut.key)).toEqual(["s"]);
    expect(run.shortcuts[0]!.changes).toContainEqual({ kind: "dialog", role: "dialog", name: "Search [email]" });
    expect(JSON.stringify(run)).not.toContain("someone@example.com");
    // No key went down with focus off the body. The page's own keydown handler moved focus into the
    // dialog's field, so the browser put that s there, once per press (the first, and the one made
    // again): the probe can't stop that with trusted keys, and loads the page again after each.
    expect(spied.counts).toEqual([{ offBody: 0, typed: 2, opened: 1 }]);
  });

  it("reports g navigating, on the same site, and keeps no URL", { timeout: 60_000 }, async () => {
    const spied = opener(`<h1>Inbox</h1>${onKey('if (event.key === "g") location.href = "/go-to-labels?account=ada";')}`);
    const run = await pressCharacterKeys(spied.open, FEW);
    expect(run.shortcuts).toEqual([{ key: "g", changes: [{ kind: "navigation", sameOrigin: true, newDocument: true }] }]);
    expect(run.stopped).toBe("done");
    // The keys after g met the page as it loaded, not the page g went to.
    expect(run.pressed).toEqual(FEW.keys);
    expect(JSON.stringify(run)).not.toMatch(/capture\.test|labels|ada/);
  });

  it("reports / moving focus to a search field, and no later key reaches the field", { timeout: 60_000 }, async () => {
    const spied = opener(`<label>Search <input id="q" type="search"></label>${onKey('if (event.key === "/" && event.target === document.body) { event.preventDefault(); q.focus(); }')}`);
    const run = await pressCharacterKeys(spied.open);
    expect(run.shortcuts).toEqual([{ key: "/", changes: [{ kind: "focus", role: "searchbox", name: "Search", field: true }] }]);
    expect(run).toMatchObject({ stopped: "done", notPressed: [], unconfirmed: [] });
    expect(run.pressed).toEqual(CHARACTER_KEYS);
    expect(spied.counts).toEqual([{ offBody: 0, typed: 0, opened: 1 }]);
  });

  it("reports a key that opens a popup, and one that opens a browser alert, which it dismisses", { timeout: 60_000 }, async () => {
    const spied = opener(`<p>Page</p>${onKey('if (event.key === "a") alert("Saved for someone@example.com"); if (event.key === "x") window.open("/help");')}`);
    const run = await pressCharacterKeys(spied.open, FEW);
    expect(run.shortcuts).toEqual([
      { key: "a", changes: [{ kind: "native-dialog", type: "alert", message: "Saved for [email]" }] },
      { key: "x", changes: [{ kind: "popup" }] },
    ]);
    // The popup was closed: only the page itself is open when the probe ends.
    expect(spied.counts[0]!.opened).toBe(1);
  });

  it("credits a popup to the key that opened it, however late Playwright reports it, and only a new window counts", { timeout: 300_000 }, async () => {
    // x opens a page three ways, and Playwright's popup event is held back from just past the key's
    // wait (250 ms) to 12 times it: the key is credited all the same, with one popup, every time. A
    // window.open into the page itself is a navigation, not a popup.
    const page = '<a id="help" href="/help" target="_blank">Help</a>';
    const opens = {
      "window.open": 'window.open("/help");',
      noopener: 'window.open("/help", "_blank", "noopener");',
      "link click": "help.click();",
    };
    const holds = [300, 1000, 3000];
    const cases = [
      ...Object.entries(opens).flatMap(([how, script]) => holds.map((hold) => ({ how, script, hold, changes: [{ kind: "popup" }] }))),
      { how: "_self", script: 'window.open("/next", "_self");', hold: 1000, changes: [{ kind: "navigation", sameOrigin: true, newDocument: true }] },
    ];
    const outcomes: { how: string; hold: number; stopped: string; shortcuts: unknown; unconfirmed: string[] }[] = [];
    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const spied = opener(`${page}${onKey(`if (event.key === "x") { ${next.script} }`)}`, { holdPopupsMs: next.hold });
        const run = await pressCharacterKeys(spied.open, { keys: ["s", "x"] });
        outcomes.push({ how: next.how, hold: next.hold, stopped: run.stopped, shortcuts: run.shortcuts, unconfirmed: run.unconfirmed });
      }
    }));
    const key = (entry: { how: string; hold: number }) => `${entry.how} ${entry.hold}`;
    outcomes.sort((a, b) => key(a).localeCompare(key(b)));
    const expected = cases.map(({ how, hold, changes }) => ({ how, hold, stopped: "done", shortcuts: [{ key: "x", changes }], unconfirmed: [] }));
    expect(outcomes).toEqual(expected.sort((a, b) => key(a).localeCompare(key(b))));
  });

  it("never credits a key with a popup the page opens by itself, however late Playwright reports it or the page settles", { timeout: 300_000 }, async () => {
    // A popup a timer opens once in the probe's watch with no key, or every 1.5 s; its report on
    // time, or held back 6 s, into the keys' waits. It is the page's own change each time: no key is
    // credited with it or followed up for it.
    // The once timer starts as the settle ends (`startingTimers`), not at the load, and opens the
    // popup 2 s later, in the 7 s watch however late the settle comes. The test makes it late: the
    // page goes to the probe up to 7.5 s after its load, so the settle ends 6 and 10 s after the load,
    // where a timer from the load (6.5 s, before card #276) opened the popup in the settle or before
    // the probe had the page. The held report comes 8 s after the settle, past the watch's end.
    const timers = {
      once: '<script>window.startTimers = () => setTimeout(() => window.open("/ad"), 2000);</script>',
      every: '<script>setInterval(() => window.open("/ad"), 1500);</script>',
    };
    const cases = [
      ...[0, 3500, 7500].flatMap((late) => [0, 6000].map((hold) => ({ timer: "once" as const, late, hold }))),
      ...[0, 6000].map((hold) => ({ timer: "every" as const, late: 0, hold })),
    ];
    const outcomes: ((typeof cases)[number] & { stopped: string; shortcuts: unknown; unconfirmed: string[]; ownChanges: unknown })[] = [];
    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { timer, late, hold } = next;
        const spied = opener(`<p>Page</p>${timers[timer]}`, { holdPopupsMs: hold, lateMs: late, startTimersAfterMs: CHARACTER_KEY_DEFAULTS.settleMs });
        const run = await pressCharacterKeys(spied.open, { keys: ["a", "s", "x", "/"], watchMs: 7000 });
        outcomes.push({ timer, late, hold, stopped: run.stopped, shortcuts: run.shortcuts, unconfirmed: run.unconfirmed, ownChanges: run.ownChanges });
      }
    }));
    const key = (entry: { timer: string; late: number; hold: number }) => `${entry.timer} ${entry.late} ${entry.hold}`;
    outcomes.sort((a, b) => key(a).localeCompare(key(b)));
    const expected = cases.map((entry) => ({ ...entry, stopped: "done", shortcuts: [], unconfirmed: [], ownChanges: [{ kind: "popup" }] }));
    expect(outcomes).toEqual(expected.sort((a, b) => key(a).localeCompare(key(b))));
  });

  it("reports a key that only shows a panel, as a change of content", { timeout: 60_000 }, async () => {
    const spied = opener(`<p>Page</p><section id="panel" hidden><h2>Shortcuts</h2><p>Press ? for help</p></section>${onKey('if (event.key === "?") panel.hidden = false;')}`);
    const run = await pressCharacterKeys(spied.open, { keys: ["?", "q"] });
    expect(run.shortcuts).toHaveLength(1);
    expect(run.shortcuts[0]!.key).toBe("?");
    expect(run.shortcuts[0]!.changes).toEqual([expect.objectContaining({ kind: "content", removed: 0 })]);
    expect((run.shortcuts[0]!.changes[0] as { added: number }).added).toBeGreaterThan(0);
  });

  it("finds nothing on a page whose shortcuts need Ctrl or Alt", { timeout: 60_000 }, async () => {
    const spied = opener(`<h1>Editor</h1><dialog id="save" aria-label="Saved">Saved</dialog>
      ${onKey('if (event.ctrlKey && event.key === "s") save.show(); if (event.altKey && event.key === "g") location.href = "/elsewhere";')}`);
    const run = await pressCharacterKeys(spied.open);
    expect(run).toEqual({ kind: "character-keys", stopped: "done", pressed: [...CHARACTER_KEYS], notPressed: [], shortcuts: [], unconfirmed: [], changesAlone: false, ownChanges: [] });
  });

  it("finds nothing on a page whose shortcut works only when its field has focus", { timeout: 60_000 }, async () => {
    const spied = opener(`<label>Notes <input id="notes"></label><dialog id="help" aria-label="Help">Help</dialog>
      ${onKey('if (event.target === notes && event.key === "s") help.show();')}`);
    const run = await pressCharacterKeys(spied.open);
    expect(run).toMatchObject({ stopped: "done", shortcuts: [], unconfirmed: [], changesAlone: false });
    expect(spied.counts).toEqual([{ offBody: 0, typed: 0, opened: 1 }]);
  });

  it("presses nothing when focus is on a field as the page loads, and says where it was", { timeout: 60_000 }, async () => {
    const spied = opener(`<label>Email <input id="email" autofocus></label>${onKey('if (event.key === "s") document.title = "s";')}`);
    const run = await pressCharacterKeys(spied.open, FEW);
    expect(run).toMatchObject({ stopped: "focus-off-body", pressed: [], notPressed: FEW.keys, shortcuts: [], focusedOn: { role: "textbox", name: "Email" } });
    expect(spied.counts).toEqual([{ offBody: 0, typed: 0, opened: 1 }]);
  });

  it("presses nothing when the body takes text", { timeout: 60_000 }, async () => {
    const spied = opener(`<script>document.body.contentEditable = "true";</script><p>Write here</p>`);
    const run = await pressCharacterKeys(spied.open, FEW);
    expect(run).toMatchObject({ stopped: "editable-body", pressed: [], notPressed: FEW.keys });
    expect(spied.counts).toEqual([{ offBody: 0, typed: 0, opened: 1 }]);
  });

  it("doesn't count a change that doesn't happen again on the page loaded again", { timeout: 60_000 }, async () => {
    // The dialog shows on the first s of the session only, as a one-shot timer would.
    const spied = opener(`<dialog id="once" aria-label="Welcome">Hi</dialog>${onKey('if (event.key === "s" && !sessionStorage.seen) { sessionStorage.seen = "1"; once.show(); }')}`);
    const run = await pressCharacterKeys(spied.open, FEW);
    expect(run).toMatchObject({ stopped: "done", shortcuts: [], unconfirmed: ["s"] });
  });

  it("doesn't count a change of content on a page that changes by itself, but still a dialog", { timeout: 60_000 }, async () => {
    const spied = opener(`<p id="clock">0</p><p id="note" hidden>Note</p><dialog id="finder" aria-label="Find">Find</dialog>
      <script>let ticks = 0; setInterval(() => { clock.textContent = String(++ticks); }, 50);</script>
      ${onKey('if (event.key === "n") note.hidden = false; if (event.key === "f") finder.show();')}`);
    const run = await pressCharacterKeys(spied.open, { keys: ["n", "f"] });
    expect(run.changesAlone).toBe(true);
    expect(run.shortcuts.map((shortcut) => shortcut.key)).toEqual(["f"]);
    expect(run.shortcuts[0]!.changes).toContainEqual({ kind: "dialog", role: "dialog", name: "Find" });
    expect(run.shortcuts[0]!.changes.some((change) => change.kind === "content")).toBe(false);
    expect(run.unconfirmed).toEqual([]);
  });

  it("stops at the most changes it follows up, and lists the keys it didn't press", { timeout: 60_000 }, async () => {
    const spied = opener(`<p id="last">-</p>${onKey('last.textContent = "Pressed " + event.key;')}`);
    const run = await pressCharacterKeys(spied.open, { keys: ["a", "b", "c", "d"], maxChanges: 2 });
    expect(run).toMatchObject({ stopped: "change-limit", pressed: ["a", "b"], notPressed: ["c", "d"] });
    expect(run.shortcuts.map((shortcut) => shortcut.key)).toEqual(["a", "b"]);
  });

  it("never credits a key with what a timer shows after a load, with or without a real shortcut", { timeout: 600_000 }, async () => {
    // A consent banner a timer shows `delay` ms after the load, as a <dialog> shown with show() or a
    // role="dialog" div unhidden; and on half the pages a real shortcut, k, that shows "Keyboard help".
    // Up to about 2 s the banner is the page's before any key: nothing but k is seen. Later than that
    // it can land in a key's wait, so a key may come back unconfirmed, but no key is ever confirmed
    // with it, and k's changes never hold it.
    const banners = {
      show: `<dialog id="banner" aria-label="Cookies">We use cookies</dialog><script>const showBanner = () => banner.show();</script>`,
      div: `<div role="dialog" id="banner" aria-label="Cookies" hidden>We use cookies</div><script>const showBanner = () => { banner.hidden = false; };</script>`,
    };
    const help = `<div role="dialog" id="help" aria-label="Keyboard help" hidden>Shortcuts</div>${onKey('if (event.key === "k") help.hidden = false;')}`;
    const settled = [0, 100, 250, 500, 1000, 1500, 2000];
    const late = [2600, 3000, 4000];
    const cases = [...settled, ...late].flatMap((delay) => (["show", "div"] as const).flatMap((banner) => [true, false].map((shortcut) => ({ delay, banner, shortcut }))));
    const outcomes: { delay: number; banner: string; shortcut: boolean; run: Awaited<ReturnType<typeof pressCharacterKeys>> }[] = [];
    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const page = `<h1>Shop</h1>${banners[next.banner]}<script>addEventListener("load", () => setTimeout(showBanner, ${next.delay}));</script>${next.shortcut ? help : ""}`;
        outcomes.push({ ...next, run: await pressCharacterKeys(opener(page).open, { keys: ["k", "l", "m"] }) });
      }
    }));
    expect(outcomes).toHaveLength(cases.length);
    const wrong = outcomes.filter(({ delay, banner, shortcut, run }) => {
      const keys = run.shortcuts.map((entry) => entry.key).join();
      // Never: a key confirmed with the banner, or a confirmed key other than k.
      if (JSON.stringify(run.shortcuts).includes("Cookies") || !["", "k"].includes(keys)) return true;
      const helps = keys === "k" && run.shortcuts[0]!.changes.some((change) => change.kind === "dialog" && change.name === "Keyboard help");
      // A role="dialog" div takes no focus: k is reported whenever it is on the page.
      if (banner === "div" && shortcut !== helps) return true;
      if (!settled.includes(delay)) return false;
      // Chromium focuses a <dialog> on show() (it has nothing focusable inside), so the probe stops
      // with focus on the banner before the first key, and credits nothing.
      if (banner === "show") return !(run.stopped === "focus-off-body" && run.pressed.length === 0 && run.focusedOn?.name === "Cookies");
      return run.stopped !== "done" || run.unconfirmed.length > 0 || run.changesAlone;
    });
    expect(wrong.map(({ delay, banner, shortcut, run }) => ({ delay, banner, shortcut, stopped: run.stopped, pressed: run.pressed, shortcuts: run.shortcuts, unconfirmed: run.unconfirmed }))).toEqual([]);
  });

  it("never credits a key with what a repeating timer changes, nor follows one up, and still reports a real shortcut", { timeout: 600_000 }, async () => {
    // A countdown (a span's text) or a carousel (a paragraph swapped for another) that changes every
    // `period` ms, and on half the pages a real shortcut near the end of the keys, o, that shows
    // "Keyboard help". Whatever the period, no key is confirmed with the timer's change, none is left
    // unconfirmed (no follow-up is spent on it), every key is pressed, and o is reported.
    const tickers = {
      countdown: `<p>Offer ends in <span id="left">900</span> s</p><script>setInterval(() => { left.textContent = String(Number(left.textContent) - 1); }, PERIOD);</script>`,
      carousel: `<div id="slides"><p>Slide 0</p></div><script>let slide = 0; setInterval(() => { const next = document.createElement("p"); next.textContent = "Slide " + (++slide % 5); slides.replaceChildren(next); }, PERIOD);</script>`,
    };
    const help = `<div role="dialog" id="help" aria-label="Keyboard help" hidden>Shortcuts</div>${onKey('if (event.key === "o") help.hidden = false;')}`;
    const keys = [..."abcdefghijklmnop"];
    const periods = [300, 500, 600, 700, 800, 1000, 1200, 1500, 2000, 3000];
    const cases = periods.flatMap((period) => (["countdown", "carousel"] as const).flatMap((ticker) => [true, false].map((shortcut) => ({ period, ticker, shortcut }))));
    const outcomes: { period: number; ticker: string; shortcut: boolean; run: Awaited<ReturnType<typeof pressCharacterKeys>> }[] = [];
    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const page = `<h1>Shop</h1>${tickers[next.ticker].replace("PERIOD", String(next.period))}${next.shortcut ? help : ""}`;
        outcomes.push({ ...next, run: await pressCharacterKeys(opener(page).open, { keys }) });
      }
    }));
    expect(outcomes).toHaveLength(cases.length);
    const wrong = outcomes.filter(({ shortcut, run }) => {
      const reported = run.shortcuts.map((entry) => entry.key).join();
      const helps = reported === "o" && run.shortcuts[0]!.changes.some((change) => change.kind === "dialog" && change.name === "Keyboard help");
      const content = run.shortcuts.some((entry) => entry.changes.some((change) => change.kind === "content"));
      return content || reported !== (shortcut ? "o" : "") || shortcut !== helps || run.stopped !== "done" || run.unconfirmed.length > 0 || !run.changesAlone;
    });
    expect(wrong.map(({ period, ticker, shortcut, run }) => ({ period, ticker, shortcut, stopped: run.stopped, pressed: run.pressed.length, shortcuts: run.shortcuts, unconfirmed: run.unconfirmed, changesAlone: run.changesAlone }))).toEqual([]);
  });

  it("reads each event the page sends once, also one sent between two reads", { timeout: 60_000 }, async () => {
    // Between two reads the page opens a popup, shows an alert, changes its address' fragment or does
    // nothing, in turn, and the test waits as a slow focus read would (card #278). Each read holds
    // just what came in since the one before: nothing is lost, nothing is read twice.
    const fresh = await openHtml(browser, "<p>Page</p>");
    try {
      const events = await PageEvents.start(fresh.page, ORIGIN);
      const actions = {
        popup: 'window.open("/ad")',
        alert: 'alert("Ad")',
        address: 'location.hash = "moved-" + Math.random()',
        nothing: "0",
      } as const;
      const expected = { popup: [{ kind: "popup" }], alert: [{ kind: "native-dialog", type: "alert", message: "Ad" }], address: [{ kind: "navigation", sameOrigin: true, newDocument: false }], nothing: [] };
      const turns = (["popup", "alert", "address", "nothing"] as const).flatMap((action) => [action, action, "nothing" as const]);
      const reads: { action: string; read: unknown }[] = [];
      expect(await events.read()).toEqual([]);
      for (const action of turns) {
        await fresh.page.evaluate(`setTimeout(() => { ${actions[action]}; }, 0)`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        reads.push({ action, read: await events.read() });
      }
      events.stop();
      expect(reads).toEqual(turns.map((action) => ({ action, read: expected[action] })));
    } finally {
      await fresh.close();
    }
  });

  it("sees what the page does while the probe reads focus, in the settle, the watch and the keys' waits, and credits no key with it", { timeout: 300_000 }, async () => {
    // Each focus read is 300 ms slower, and in that time, after the window's events were read, the
    // page opens a popup, shows an alert or changes the fragment of its address (card #278):
    // - in every such time before a key: the page is never quiet, so no key is pressed;
    // - once, 6.5 s after its load, in the watch with no key (7 s here, as in the test above);
    // - once, in the first or the second such time after the first key: its own window's, or just
    //   before the next key's press. It is the page's own, not a key's, and no key is followed up.
    // k, a real shortcut, still shows its help.
    const actions = {
      popup: 'window.open("/ad")',
      alert: 'alert("Ad")',
      address: 'location.hash = "moved-" + (sessionStorage.moves = Number(sessionStorage.moves || 0) + 1)',
    };
    const changes = { popup: { kind: "popup" }, alert: { kind: "native-dialog", type: "alert", message: "Ad" }, address: { kind: "navigation", sameOrigin: true, newDocument: false } };
    const when = {
      settle: "true",
      watch: "performance.now() >= 6500 && !sessionStorage.fired",
      "key, 1st": "sessionStorage.pressed && !sessionStorage.fired && (sessionStorage.gaps = Number(sessionStorage.gaps || 0) + 1) === 1",
      "key, 2nd": "sessionStorage.pressed && !sessionStorage.fired && (sessionStorage.gaps = Number(sessionStorage.gaps || 0) + 1) === 2",
    };
    const help = `<div role="dialog" id="help" aria-label="Keyboard help" hidden>Shortcuts</div>${onKey('sessionStorage.pressed = "1"; if (event.key === "k") help.hidden = false;')}`;
    const cases = (Object.keys(when) as (keyof typeof when)[]).flatMap((phase) => (Object.keys(actions) as (keyof typeof actions)[]).map((action) => ({ phase, action })));
    const outcomes: { phase: string; action: string; stopped: string; pressed: number; shortcuts: unknown; unconfirmed: string[]; ownChanges: unknown }[] = [];
    const queue = [...cases];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const gap = `<script>globalThis.inGap = () => { if (${when[next.phase]}) { sessionStorage.fired = "1"; setTimeout(() => { ${actions[next.action]}; }, 0); } };</script>`;
        const run = await pressCharacterKeys(opener(`<h1>Shop</h1>${help}${gap}`, { slowFocusMs: 300 }).open, { keys: ["a", "s", "k", "x"], watchMs: next.phase === "watch" ? 7000 : undefined });
        const shortcuts = run.shortcuts.map((entry) => ({ key: entry.key, help: entry.changes.some((change) => change.kind === "dialog" && change.name === "Keyboard help") }));
        outcomes.push({ ...next, stopped: run.stopped, pressed: run.pressed.length, shortcuts, unconfirmed: run.unconfirmed, ownChanges: run.ownChanges });
      }
    }));
    const key = (entry: { phase: string; action: string }) => `${entry.phase} ${entry.action}`;
    outcomes.sort((a, b) => key(a).localeCompare(key(b)));
    const expected = cases.map(({ phase, action }) =>
      phase === "settle"
        ? { phase, action, stopped: "unsettled", pressed: 0, shortcuts: [], unconfirmed: [], ownChanges: [] }
        : { phase, action, stopped: "done", pressed: 4, shortcuts: [{ key: "k", help: true }], unconfirmed: [], ownChanges: [changes[action]] },
    );
    expect(outcomes).toEqual(expected.sort((a, b) => key(a).localeCompare(key(b))));
  });

  it("goes through a beforeunload guard on its own loads, and counts a key that tries to leave", { timeout: 60_000 }, async () => {
    // "You have unsaved changes": a key press is a user activation, so loading the page again after a
    // key asks whether to leave. The probe's own load leaves; a key's own navigation is held there.
    const spied = opener(`<h1>Sign up</h1><p id="panel" hidden>Help panel</p>
      <script>addEventListener("beforeunload", (event) => { event.preventDefault(); event.returnValue = ""; });</script>
      ${onKey('if (event.key === "p") panel.hidden = false; if (event.key === "g") location.href = "/next";')}`);
    const run = await pressCharacterKeys(spied.open, { keys: ["p", "g", "x"] });
    expect(run).toMatchObject({ stopped: "done", pressed: ["p", "g", "x"], unconfirmed: [] });
    expect(run.shortcuts.map((shortcut) => shortcut.key)).toEqual(["p", "g"]);
    expect(run.shortcuts[0]!.changes.map((change) => change.kind)).toEqual(["content"]);
    expect(run.shortcuts[1]!.changes).toEqual([{ kind: "native-dialog", type: "beforeunload", message: "" }]);
  });

  it("stops when the page goes to another address by itself after it loads, before any key, however fast the probe starts", { timeout: 120_000 }, async () => {
    // The page leaves as the probe begins to watch it, 800 ms into the settle, or as the settle ends,
    // each time after a start with no extra time or 1.5 s more. Before card #284 the page left 800 ms
    // after its load, a timer a start that slow outlasted. Every key changes the title, so a key
    // pressed on the page it went to changes content and is followed up.
    const body = `<p>Redirecting</p><script>window.leave = () => { if (location.pathname === "/") location.href = "/elsewhere"; };</script>${onKey("document.title = event.key;")}`;
    const cases = [0, 1500].flatMap((slow) => [0, 800, CHARACTER_KEY_DEFAULTS.settleMs].map((leave) => ({ slow, leave })));
    const outcomes: ((typeof cases)[number] & Pick<Awaited<ReturnType<typeof pressCharacterKeys>>, "stopped" | "pressed" | "notPressed" | "shortcuts" | "unconfirmed">)[] = [];
    const queue = [...cases];
    await Promise.all(Array.from({ length: 3 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { slow, leave } = next;
        const spied = opener(body, { slowEvaluateMs: slow, leaveAfterWatchedMs: leave });
        const run = await pressCharacterKeys(spied.open, FEW);
        outcomes.push({ slow, leave, stopped: run.stopped, pressed: run.pressed, notPressed: run.notPressed, shortcuts: run.shortcuts, unconfirmed: run.unconfirmed });
      }
    }));
    outcomes.sort((a, b) => cases.findIndex((entry) => entry.slow === a.slow && entry.leave === a.leave) - cases.findIndex((entry) => entry.slow === b.slow && entry.leave === b.leave));
    expect(outcomes).toEqual(cases.map((entry) => ({ ...entry, stopped: "unsettled", pressed: [], notPressed: FEW.keys, shortcuts: [], unconfirmed: [] })));
  });

  it("closes the fresh context whatever happens", { timeout: 60_000 }, async () => {
    let closed = 0;
    const open = async (): Promise<FreshPage> => {
      const fresh = await openHtml(browser, "<p>Page</p>");
      return { page: fresh.page, close: async () => { closed += 1; await fresh.close(); } };
    };
    await pressCharacterKeys(open, { keys: ["a"] });
    expect(closed).toBe(1);
    const failing = async (): Promise<FreshPage> => {
      const fresh = await open();
      await fresh.page.close();
      return fresh;
    };
    await expect(pressCharacterKeys(failing, { keys: ["a"] })).rejects.toThrow();
    expect(closed).toBe(2);
  });

  it("never touches the page under test: no key reaches it, and its fields and pages stay as they were", { timeout: 60_000 }, async () => {
    const body = `<label>Notes <input id="notes" value="Typed by the test"></label><dialog id="search" aria-label="Search">Search</dialog>
      <script>window.keys = 0; addEventListener("keydown", () => { window.keys += 1; }, true);</script>${onKey('if (event.key === "s") search.show();')}`;
    const original = await openHtml(browser, body);
    try {
      const pagesBefore = original.page.context().pages().length;
      const evidence = new MemoryEvidenceStore("run_keys");
      const context: ObserveContext = { runId: "run_keys", flowId: "f1", scenario: "initial-state", evidence, environment: ENVIRONMENT, steps: 0 };
      const observed = await observeCharacterKeys(original.page, context, opener(body).open, FEW);
      const [probe] = observed.observation.browser.probes;
      expect(probe).toMatchObject({ kind: "character-keys", stopped: "done", shortcuts: [{ key: "s" }], evidence: [{ kind: "trace_step", ref: "run_keys/trace_step/f1-s1-character-keys.json" }] });
      expect(observed.observation.browser.evidence.map((ref) => ref.ref)).toEqual(["run_keys/tree_diff/f1-s1-after.json", "run_keys/trace_step/f1-s1-character-keys.json"]);
      expect(observed.observation.context.stepId).toBe("s1");
      // The record keeps no URL; the step's own snapshot is the page under test's, as for every probe.
      expect(String(evidence.items.get("run_keys/trace_step/f1-s1-character-keys.json"))).not.toContain("capture.test");

      const state = await original.page.evaluate(() => ({ keys: (window as unknown as { keys: number }).keys, value: (document.getElementById("notes") as HTMLInputElement).value, open: (document.getElementById("search") as HTMLDialogElement).open }));
      expect(state).toEqual({ keys: 0, value: "Typed by the test", open: false });
      expect(original.page.context().pages().length).toBe(pagesBefore);
    } finally {
      await original.close();
    }
  });

  it("presses nothing when the page under test isn't the one the opener loads", { timeout: 60_000 }, async () => {
    const body = `<p>Step</p>${onKey('if (event.key === "s") document.title = "changed";')}`;
    const spied = opener(body);
    const original = await openHtml(browser, body);
    try {
      await original.page.goto(`${ORIGIN}/next`);
      const context: ObserveContext = { runId: "run_keys", flowId: "f1", scenario: "initial-state", evidence: new MemoryEvidenceStore("run_keys"), environment: ENVIRONMENT, steps: 0 };
      const observed = await observeCharacterKeys(original.page, context, spied.open, FEW);
      expect(observed.observation.browser.probes).toEqual([expect.objectContaining({ kind: "character-keys", stopped: "other-page", pressed: [], notPressed: FEW.keys })]);
      expect(spied.counts).toHaveLength(1);
    } finally {
      await original.close();
    }
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = readdirSync(FIXTURES).filter((name) => /^fx-\d{2}$/.test(name)).sort();
const FIXTURE_ORIGIN = "http://fixtures.test";

function fixtureOpener(id: string) {
  return async (): Promise<FreshPage> => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "UTC" });
    const tab = await context.newPage();
    const html = readFileSync(join(FIXTURES, id, "index.html"));
    // Read only: the fixture page is served as it is, and any other request is refused.
    await context.route("**/*", (route) => (route.request().url().startsWith(`${FIXTURE_ORIGIN}/${id}/`) ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }) : route.abort()));
    await tab.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
    return { page: tab, close: () => context.close() };
  };
}

describe("character-keys over every fixture page", () => {
  // At least the 29 locked ones; no exact count, so a fixture added on main is checked, not a failure.
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(29));

  it("presses every key on every page without a failure, and none changes anything", { timeout: 600_000 }, async () => {
    const outcomes: { id: string; error?: string; stopped?: string; shortcuts?: string[]; unconfirmed?: string[]; changesAlone?: boolean; ownChanges?: number; ms?: number }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const started = Date.now();
        try {
          const run = await pressCharacterKeys(fixtureOpener(id));
          outcomes.push({ id, stopped: run.stopped, shortcuts: run.shortcuts.map((shortcut) => shortcut.key), unconfirmed: run.unconfirmed, changesAlone: run.changesAlone, ownChanges: run.ownChanges.length, ms: Date.now() - started });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message });
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    console.log(`character-keys run times (ms, four pages at once): ${outcomes.map((outcome) => `${outcome.id} ${outcome.ms}`).join(", ")}`);
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // No fixture has a character key shortcut today; a change here needs a look before the 2.1.4 rule lands.
    expect(outcomes.filter((outcome) => outcome.stopped !== "done" || outcome.shortcuts!.length > 0 || outcome.unconfirmed!.length > 0 || outcome.changesAlone || outcome.ownChanges! > 0)).toEqual([]);
  });
});
