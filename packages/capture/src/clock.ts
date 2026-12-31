// The clock-advance probe (decision #103, 2.2.1 Timing Adjustable). A time limit set by a page
// shows only after minutes or hours, so the probe loads the page again in a context of its own,
// with Playwright's fake clock, and fast-forwards the page's own timers (never the server's) to a
// few checkpoints, up to 20 hours after the load. It stops at the first checkpoint where something
// changed: the top frame navigated or its URL changed, a dialog, alertdialog or alert appeared (or
// the page opened a browser alert, confirm or prompt), or a field that had a value on load has none.
//
// The page under test is never touched: the fresh page comes from the run's own opener, so it has
// the run's viewport, locale, timezone, permissions and network guard, and it is closed afterwards.
// The opener loads the page; the probe then installs the clock and loads it once more, so the load it
// measures runs under the fake clock from its first script. The opener loads the flow's start page,
// so when the step's view is another page (the flow followed a link or submitted a form), the fresh
// page isn't the one under test: the probe then measures nothing, and the step is skipped with that
// reason. It sends no input. Only the elapsed time, what changed (scrubbed, no URL) and the scrubbed
// tree diff are kept.

import type { Clock, Dialog, Page, Request } from "playwright";
import type { A11ySnapshot, ProbeResult, TimeLimitChange, TreeDiff } from "@ally-ai/shared";
import { diffSnapshots, subtreeText } from "./diff.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubJson, scrubText } from "./scrub.ts";
import { captureTree } from "./snapshot.ts";
import { isWithin } from "./tree.ts";

export type TimeLimitProbe = Extract<ProbeResult, { kind: "time-limit" }>;

/** A page freshly loaded in a browser context of its own, closed with that context. */
export interface FreshPage {
  page: Page;
  close(): Promise<void>;
}

/** Opens the page under test again, freshly loaded, in a new browser context with the run's options. */
export type OpenFreshPage = () => Promise<FreshPage>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The most fake time the probe moves the page's clock past its load. */
export const CLOCK_LIMIT_MS = 20 * HOUR;

/** Where the probe looks, in fake time after the load: 1, 5, 20, 60 and 120 minutes, then every 2 hours to 20 hours. */
export const CLOCK_CHECKPOINTS_MS: readonly number[] = [1, 5, 20, 60, 120].map((minutes) => minutes * MINUTE).concat(Array.from({ length: 9 }, (_, index) => (index + 2) * 2 * HOUR));

/** Of each step to a checkpoint, the last part is run tick by tick, so what a fired timer starts (a dialog shown a moment later) runs too. */
const FOLLOW_UP_MS = 1_000;
/** Real time the page runs with a flowing clock after its load, before the clock is paused. */
const BASELINE_MS = 1_000;
/** Real time given at each checkpoint for work that isn't a timer (a fetch's answer, a render). */
const SETTLE_MS = 250;
/** Ahead of the flowing fake clock when it is paused; enough when the pause reaches the page in time (see pauseAhead). */
const PAUSE_MARGIN_MS = 250;

const TEXT_CAP = 600;
const NAME_CAP = 200;
const CONTROL_CAP = 10;

const CHANGE_DIALOG_ROLES = new Set(["dialog", "alertdialog", "alert"]);
const VALUE_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);
const CONTROL_ROLES = new Set(["button", "link", "checkbox", "menuitem", "radio", "switch"]);

export interface ClockOptions {
  /** Checkpoints in ms after the load, ascending. Any past CLOCK_LIMIT_MS is dropped. */
  checkpointsMs?: readonly number[];
}

/** Why a clock-advance step measured nothing; the executor skips the step with this reason. */
export const CLOCK_OTHER_PAGE = "the run's opener loads the flow's start page and the step's view is another page, so that page's clock wasn't measured";

/**
 * Pauses the flowing fake clock a little ahead of where it is (decision #212). The target is taken in
 * Node, but the page compares it with its own clock, which runs on until the command arrives. When
 * the command is slower than the margin, Playwright throws "Cannot fast-forward to the past", but only
 * after it has paused that clock in every frame. A paused clock doesn't move, and it is behind the
 * real one (it started at Node's time and runs no faster), so a target taken after that failure is
 * ahead of it however late the second command arrives. There is no third try: a second failure
 * means Playwright no longer pauses first, and the probe fails rather than guess.
 */
async function pauseAhead(clock: Clock): Promise<void> {
  try {
    await clock.pauseAt(Date.now() + PAUSE_MARGIN_MS);
  } catch (error) {
    if (!/Cannot fast-forward to the past/.test((error as Error)?.message ?? "")) throw error;
    await clock.pauseAt(Date.now() + PAUSE_MARGIN_MS);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Whitespace collapsed, cut at `cap` characters, then scrubbed. */
function capped(text: string, cap: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return scrubText(flat.length > cap ? `${flat.slice(0, cap)}…` : flat);
}

/** The URL without its fragment: a fragment change doesn't load anything. */
export function withoutFragment(url: string): string {
  const at = url.indexOf("#");
  return at === -1 ? url : url.slice(0, at);
}

/** The URL's origin, or undefined when it has none that parses. */
export function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Dialogs, alertdialogs and alerts that appeared, and alerts whose text appeared; none inside another that appeared. */
function dialogChanges(after: A11ySnapshot, diff: TreeDiff): TimeLimitChange[] {
  const added = new Set(diff.added);
  const roots = diff.added.filter((key) => CHANGE_DIALOG_ROLES.has(after.nodes[key]!.role));
  for (const { root } of diff.liveRegionChanges) {
    if (!added.has(root) && after.nodes[root]?.role === "alert") roots.push(root);
  }
  const outermost = roots.filter((key) => !roots.some((other) => other !== key && isWithin(after, key, other)));
  return outermost.map((key) => {
    const node = after.nodes[key]!;
    const controls = after.order
      .filter((inner) => inner !== key && CONTROL_ROLES.has(after.nodes[inner]!.role) && isWithin(after, inner, key))
      .slice(0, CONTROL_CAP)
      .map((inner) => {
        const control = after.nodes[inner]!;
        return { role: control.role, name: capped(control.name || control.text || subtreeText(after, inner), NAME_CAP) };
      });
    return { kind: "dialog", role: node.role as "dialog" | "alertdialog" | "alert", key, name: capped(node.name, NAME_CAP), text: capped(subtreeText(after, key), TEXT_CAP), controls };
  });
}

/** Fields that had a value on load and have none now. A field that is gone isn't one. */
function clearedFields(before: A11ySnapshot, after: A11ySnapshot): TimeLimitChange[] {
  const out: TimeLimitChange[] = [];
  for (const key of before.order) {
    const was = before.nodes[key]!;
    const now = after.nodes[key];
    if (!now || !VALUE_ROLES.has(was.role) || !was.value?.trim()) continue;
    if (!now.value?.trim()) out.push({ kind: "field-cleared", key, role: was.role, name: capped(was.name, NAME_CAP) });
  }
  return out;
}

/**
 * Loads the page again with a fake clock and fast-forwards its timers, checkpoint by checkpoint, to
 * the first change or 20 h. Sends no input; the fresh context is closed whatever happens. Given
 * `pageUrl` (the page under test's), it returns null when the fresh page, once loaded, is at another
 * URL (other than in its fragment): what it would measure is another page's.
 */
export async function advanceClock(open: OpenFreshPage, options?: ClockOptions & { pageUrl?: undefined }): Promise<TimeLimitProbe>;
export async function advanceClock(open: OpenFreshPage, options: ClockOptions & { pageUrl: string }): Promise<TimeLimitProbe | null>;
export async function advanceClock(open: OpenFreshPage, options: ClockOptions & { pageUrl?: string } = {}): Promise<TimeLimitProbe | null> {
  const checkpoints = (options.checkpointsMs ?? CLOCK_CHECKPOINTS_MS).filter((at) => at > 0 && at <= CLOCK_LIMIT_MS);
  const fresh = await open();
  try {
    const { page } = fresh;
    const clock = page.context().clock;
    await clock.install({ time: Date.now() });
    // The opener's load ran on the real clock; this one runs on the fake one from its first script.
    await page.reload();
    await sleep(BASELINE_MS);
    await pauseAhead(clock);

    const loadedUrl = page.url();
    if (options.pageUrl !== undefined && withoutFragment(loadedUrl) !== withoutFragment(options.pageUrl)) return null;
    const loadedOrigin = originOf(loadedUrl);
    const before = (await captureTree(page)).snapshot;
    const navigations: { sameOrigin: boolean }[] = [];
    const natives: TimeLimitChange[] = [];
    const onRequest = (request: Request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push({ sameOrigin: originOf(request.url()) === loadedOrigin });
    };
    const onDialog = (dialog: Dialog) => {
      natives.push({ kind: "native-dialog", type: dialog.type() as "alert" | "confirm" | "prompt" | "beforeunload", message: capped(dialog.message(), TEXT_CAP) });
      dialog.dismiss().catch(() => undefined);
    };
    page.on("request", onRequest);
    page.on("dialog", onDialog);

    const navigated = (): TimeLimitChange[] => {
      if (navigations.length > 0) return [{ kind: "navigation", sameOrigin: navigations.every((entry) => entry.sameOrigin) }];
      const url = page.url();
      return withoutFragment(url) === withoutFragment(loadedUrl) ? [] : [{ kind: "navigation", sameOrigin: originOf(url) === loadedOrigin }];
    };

    let current = 0;
    let since = 0;
    const changed = (changes: TimeLimitChange[], diff?: TreeDiff): TimeLimitProbe => ({ kind: "time-limit", stopped: "change", elapsedMs: current, sinceMs: since, changes, ...(diff ? { diff: scrubJson(diff) } : {}), evidence: [] });
    for (const at of checkpoints) {
      const step = at - current;
      const follow = Math.min(FOLLOW_UP_MS, step);
      if (step > follow) await clock.fastForward(step - follow);
      await clock.runFor(follow);
      current = at;
      await sleep(SETTLE_MS);

      const navigation = navigated();
      if (navigation.length > 0) {
        // A new document: its tree is no diff of the old one, so none is kept.
        return changed([...navigation, ...natives]);
      }
      let after: A11ySnapshot;
      try {
        after = (await captureTree(page)).snapshot;
      } catch (error) {
        // A navigation that started while the tree was read takes the document away.
        const late = navigated();
        if (late.length === 0) throw error;
        return changed([...late, ...natives]);
      }
      const diff = diffSnapshots(before, after);
      const changes = [...natives, ...dialogChanges(after, diff), ...clearedFields(before, after)];
      if (changes.length > 0) return changed(changes, diff);
      since = at;
    }
    return { kind: "time-limit", stopped: "limit", elapsedMs: current, sinceMs: since, changes: [], evidence: [] };
  } finally {
    await fresh.close();
  }
}

/**
 * The clock-advance plan probe. The page under test is only read (its tree, for the step's view);
 * the clock runs in a fresh page from `open`. The probe's result, scrubbed, is the step's evidence.
 * Null, with nothing kept, when the fresh page isn't at the page under test's URL (CLOCK_OTHER_PAGE).
 */
export async function observeClock(page: Page, context: ObserveContext, open: OpenFreshPage, options: ClockOptions = {}): Promise<Observed | null> {
  const probe = await advanceClock(open, { ...options, pageUrl: page.url() });
  if (!probe) return null;
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const { stopped, elapsedMs, sinceMs, changes, diff } = probe;
  probe.evidence = [await context.evidence.putJson("tree_diff", `${prefix}-clock.json`, { stopped, elapsedMs, sinceMs, changes, diff })];
  const tree = await captureTree(page);
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), ...probe.evidence];
  const browser = { after: tree.snapshot, probes: [probe], evidence };
  return { observation: stepObservation(context, stepId, "load the page again with a fake clock and fast-forward its timers", browser), tree };
}
