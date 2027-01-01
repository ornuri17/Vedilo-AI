// Run states in capture (decision 0042): put a page in a screen size, browser zoom and user text
// spacing, measure that it got there, and put it back. Nothing here runs a page script or adds a DOM
// node: zoom is a device metrics override and spacing an inspector stylesheet, both over CDP, and
// the measurement reads from an isolated world the page's own scripts can't reach. A screenshot in
// a zoomed state goes through `screenshot` here, because Playwright's own drops the zoom.

import type { BrowserContextOptions, CDPSession, Page } from "playwright";
import type { RunState, TextSpacing } from "@vedilo/shared";
import { cdpSession } from "./cdp.ts";

/**
 * The viewport and scale a new context needs to open in `state`: the window size divided by the
 * zoom, at a device scale factor of the zoom, as Chromium lays out a zoomed page. Text spacing
 * can't be set before a page exists, so a page opened with these still needs `applyState`. Such a
 * page is in the state's size and zoom, but `stateOf` doesn't know it: its environment records no
 * state until `applyState` is called on it.
 */
export function contextOptionsFor(state: RunState): Pick<BrowserContextOptions, "viewport" | "deviceScaleFactor"> {
  const zoom = state.zoom ?? 1;
  return { viewport: layoutViewport(state), deviceScaleFactor: zoom };
}

/** The CSS pixels a page lays out in under the state: the window size divided by the zoom. */
export function layoutViewport(state: RunState): { width: number; height: number } {
  const zoom = state.zoom ?? 1;
  return { width: Math.round(state.viewport.width / zoom), height: Math.round(state.viewport.height / zoom) };
}

/** The stylesheet that sets the spacing; every value is `!important`, so only a page's own `!important` rules can win. */
export function textSpacingCss(spacing: TextSpacing): string {
  return [
    `*, *::before, *::after { line-height: ${spacing.lineHeight} !important; letter-spacing: ${spacing.letterSpacing}em !important; word-spacing: ${spacing.wordSpacing}em !important; }`,
    `p { margin-bottom: ${spacing.paragraphSpacing}em !important; }`,
  ].join("\n");
}

export interface AppliedState {
  state: RunState;
  /**
   * Puts the page back as it was before `applyState`: the viewport, the zoom and the spacing. A state
   * applied on top of this one is undone first. Safe to call twice.
   */
  undo(): Promise<void>;
}

interface Entry extends AppliedState {
  /** Sends this state's zoom again, after a state above it put the viewport back. */
  rezoom(): Promise<void>;
  /** Takes a screenshot through this state's own session, so the shot is taken in the zoom this session sent, and the zoom stays after it. */
  capture(options: ScreenshotOptions): Promise<Buffer>;
}

const applied = new WeakMap<Page, Entry[]>();

/** The state last applied to the page and not yet undone; undefined when none was. */
export function stateOf(page: Page): RunState | undefined {
  return applied.get(page)?.at(-1)?.state;
}

/**
 * Switches a live page into `state`, on top of any state already applied. The zoom lasts until
 * `undo`, as long as every screenshot is taken with this module's `screenshot`: Playwright's
 * `page.screenshot` takes the shot at 100% and leaves the page there. The spacing lasts for the current document only, so after a navigation `stateReached`
 * reads "not reached" until it is applied again. Check `stateReached` before trusting anything
 * captured in the state.
 */
export async function applyState(page: Page, state: RunState): Promise<AppliedState> {
  const previous = page.viewportSize();
  if (!previous) throw new Error("applyState needs a page with a fixed viewport, so it can be put back");
  // A session of its own: what it enables and overrides goes away with it, and capture's shared session is untouched.
  const cdp = await page.context().newCDPSession(page);
  const before = await layoutOf(cdp).catch(async (error: unknown) => {
    await cdp.detach().catch(() => undefined);
    throw error;
  });
  const stack = applied.get(page) ?? [];
  applied.set(page, stack);
  let styleSheetId: string | undefined;
  let done = false;
  const rezoom = async () => {
    if (state.zoom === undefined) return;
    // Chromium kept the device scale at 1 when a session re-sent the override it last sent, so clear it first.
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...layoutViewport(state), deviceScaleFactor: state.zoom, mobile: false });
  };
  const undo = async () => {
    if (done) return;
    done = true;
    const index = stack.indexOf(entry);
    for (const above of stack.slice(index + 1).reverse()) await above.undo();
    stack.splice(stack.indexOf(entry), 1);
    if (page.isClosed()) return;
    if (styleSheetId) await cdp.send("CSS.setStyleSheetText", { styleSheetId, text: "" }).catch(() => undefined); // gone with a navigation
    if (state.zoom !== undefined) await cdp.send("Emulation.clearDeviceMetricsOverride");
    // Playwright's own viewport replaces any zoom, so the state below, if it has one, sends its zoom again.
    await page.setViewportSize(previous);
    await stack.at(-1)?.rezoom();
    await waitForLayout(cdp, (layout) => sameLayout(layout, before));
    await cdp.detach().catch(() => undefined);
  };
  const capture = async (options: ScreenshotOptions) => {
    const css = screenshotCss(options);
    let shotSheetId: string | undefined;
    try {
      if (css) {
        await cdp.send("DOM.enable");
        await cdp.send("CSS.enable");
        const frameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
        shotSheetId = (await cdp.send("CSS.createStyleSheet", { frameId })).styleSheetId;
        await cdp.send("CSS.setStyleSheetText", { styleSheetId: shotSheetId, text: css });
        await nextFrames(cdp);
      }
      // Asked for from this session, a clipped shot is laid out with this session's metrics: the zoom.
      return await protocolShot(cdp, options);
    } finally {
      if (shotSheetId) await cdp.send("CSS.setStyleSheetText", { styleSheetId: shotSheetId, text: "" }).catch(() => undefined);
      await waitForLayout(cdp, (layout) => layoutProblems(layout, state).length === 0);
    }
  };
  const entry: Entry = { state, undo, rezoom, capture };
  stack.push(entry);
  try {
    await page.setViewportSize(state.viewport);
    await rezoom();
    if (state.textSpacing) {
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const frameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
      styleSheetId = (await cdp.send("CSS.createStyleSheet", { frameId })).styleSheetId;
      await cdp.send("CSS.setStyleSheetText", { styleSheetId, text: textSpacingCss(state.textSpacing) });
    }
    await waitForLayout(cdp, (layout) => layoutProblems(layout, state).length === 0);
  } catch (error) {
    await undo().catch(() => undefined);
    throw error;
  }
  return { state, undo };
}

export interface ScreenshotOptions {
  /** The part of the viewport to take, in CSS pixels. */
  clip: { x: number; y: number; width: number; height: number };
  /** "hide" makes the text caret transparent for the shot, as Playwright's option does. */
  caret?: "hide" | "initial";
  /**
   * "disabled" runs CSS animations and transitions to their end for the shot, as Playwright's option
   * does. In a zoomed state an inspector stylesheet does it, which reaches CSS animations and
   * transitions but not ones a script starts with the Web Animations API.
   */
  animations?: "disabled" | "allow";
  /** A JPEG at `quality` (1 to 100), scaled by `scale` (above 0, at most 1), instead of a PNG: the media frames (decision #272). */
  jpeg?: { quality: number; scale: number };
}

/** A shot over the protocol on `cdp`. The clip is in the viewport, as Playwright's is; the protocol's is in the document, so the scroll is added, as Playwright does. */
async function protocolShot(cdp: CDPSession, options: ScreenshotOptions): Promise<Buffer> {
  const [scrollX, scrollY] = (await evaluateIsolated(cdp, "[scrollX, scrollY]")) as [number, number];
  const clip = { ...options.clip, x: options.clip.x + scrollX, y: options.clip.y + scrollY, scale: options.jpeg?.scale ?? 1 };
  const format = options.jpeg ? { format: "jpeg" as const, quality: options.jpeg.quality } : { format: "png" as const };
  const { data } = await cdp.send("Page.captureScreenshot", { ...format, clip });
  return Buffer.from(data, "base64");
}

/**
 * Takes a screenshot of part of the viewport in the state the page is in. Every screenshot capture
 * takes goes through here. With no zoomed state it is Playwright's `page.screenshot`, or for a scaled JPEG (`jpeg`) the protocol's over capture's session. In a zoomed
 * state that one would be taken at 100%: Chromium lays a clipped shot out with the metrics of the
 * session that asks for it (Playwright's, at a scale of 1) and leaves them in place afterwards, which
 * drops the zoom. So the shot is taken through the state's own session instead.
 */
export async function screenshot(page: Page, options: ScreenshotOptions): Promise<Buffer> {
  // Applying a state sets the viewport, which replaces the zoom of any state below it: only the top one's zoom is in effect.
  const top = applied.get(page)?.at(-1);
  if (top?.state.zoom !== undefined) return top.capture(options);
  // Playwright's can't scale a shot down, so a JPEG frame is asked for from capture's own session.
  if (options.jpeg) return protocolShot(await cdpSession(page), options);
  return page.screenshot(options);
}

/** The inspector stylesheet that gives a zoomed shot Playwright's `caret` and `animations` options; empty when neither is asked for. */
function screenshotCss(options: ScreenshotOptions): string {
  const rules: string[] = [];
  if (options.caret === "hide") rules.push("*, *::before, *::after { caret-color: transparent !important; }");
  if (options.animations === "disabled") {
    rules.push(
      "*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition-duration: 0s !important; transition-delay: 0s !important; }",
    );
  }
  return rules.join("\n");
}

/** Waits two frames, so a stylesheet just set is painted before a shot. */
async function nextFrames(cdp: CDPSession): Promise<void> {
  await evaluateIsolated(cdp, "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))", true);
}

export interface StateCheck {
  reached: boolean;
  measured: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    /** Only for a state with text spacing: how many text elements were read, and how many had the spacing. */
    textSamples?: number;
    textSamplesMatching?: number;
  };
  /** Why the state wasn't reached, in plain words; empty when it was. */
  problems: string[];
}

/** How many text elements the spacing is read on. */
const TEXT_SAMPLES = 40;

interface PageFacts {
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  samples: { tag: string; fontSize: number; lineHeight: string; letterSpacing: string; wordSpacing: string; marginBottom: string }[];
}

// Runs in an isolated world: the page's scripts can't replace getComputedStyle or innerWidth there.
const readFacts = (limit: number) => `(() => {
  const samples = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text && samples.length < ${limit}; text = walker.nextNode()) {
    const element = text.parentElement;
    if (!element || seen.has(element) || !text.data.trim() || element.getClientRects().length === 0) continue;
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(element.tagName)) continue;
    seen.add(element);
    const style = getComputedStyle(element);
    samples.push({ tag: element.tagName.toLowerCase(), fontSize: parseFloat(style.fontSize), lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing, marginBottom: style.marginBottom });
  }
  return { innerWidth, innerHeight, devicePixelRatio, samples };
})()`;

/** A computed length equals `factor` times the font size, to within rounding. "normal" never does, unless the factor is 0. */
function hasSpacing(computed: string, factor: number, fontSize: number): boolean {
  const px = computed === "normal" ? 0 : Number.parseFloat(computed);
  if (!Number.isFinite(px)) return false;
  return Math.abs(px - factor * fontSize) <= Math.max(0.05, factor * fontSize * 0.01);
}

function sampleMatches(sample: PageFacts["samples"][number], spacing: TextSpacing): boolean {
  return (
    sample.lineHeight !== "normal" &&
    hasSpacing(sample.lineHeight, spacing.lineHeight, sample.fontSize) &&
    hasSpacing(sample.letterSpacing, spacing.letterSpacing, sample.fontSize) &&
    hasSpacing(sample.wordSpacing, spacing.wordSpacing, sample.fontSize) &&
    (sample.tag !== "p" || hasSpacing(sample.marginBottom, spacing.paragraphSpacing, sample.fontSize))
  );
}

type Layout = Omit<PageFacts, "samples">;

/** How long applyState and undo wait for the page to lay out at its new size: Chromium applies it a frame or more later. */
const LAYOUT_WAIT_MS = 2000;

async function layoutOf(cdp: CDPSession): Promise<Layout> {
  const { innerWidth, innerHeight, devicePixelRatio } = await pageFacts(cdp, 0);
  return { innerWidth, innerHeight, devicePixelRatio };
}

const sameLayout = (a: Layout, b: Layout) => a.innerWidth === b.innerWidth && a.innerHeight === b.innerHeight && a.devicePixelRatio === b.devicePixelRatio;

/** Waits until the page's layout is `wanted`, or the wait runs out; a page that never gets there is left for stateReached to report. */
async function waitForLayout(cdp: CDPSession, wanted: (layout: Layout) => boolean): Promise<void> {
  const deadline = Date.now() + LAYOUT_WAIT_MS;
  for (;;) {
    const layout = await layoutOf(cdp).catch(() => undefined); // mid-navigation
    if ((layout && wanted(layout)) || Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Why the layout isn't the state's: its size, divided by the zoom, and the device pixel ratio equal to the zoom. */
function layoutProblems(layout: Layout, state: RunState): string[] {
  const problems: string[] = [];
  const expected = layoutViewport(state);
  if (Math.abs(layout.innerWidth - expected.width) > 1 || Math.abs(layout.innerHeight - expected.height) > 1) {
    problems.push(`the page lays out at ${layout.innerWidth} by ${layout.innerHeight} pixels, not ${expected.width} by ${expected.height}`);
  }
  if (state.zoom !== undefined && Math.abs(layout.devicePixelRatio - state.zoom) > 0.01) {
    problems.push(`the device pixel ratio is ${layout.devicePixelRatio}, not the zoom of ${state.zoom}`);
  }
  return problems;
}

/** Each session's isolated world, made once, and again only after a navigation took it away. */
const worlds = new WeakMap<CDPSession, number>();

async function isolatedWorld(cdp: CDPSession): Promise<number> {
  const known = worlds.get(cdp);
  if (known !== undefined) return known;
  const frameId = (await cdp.send("Page.getFrameTree")).frameTree.frame.id;
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId, worldName: "vedilo-state" });
  worlds.set(cdp, executionContextId);
  return executionContextId;
}

/** Evaluates `expression` in the session's isolated world, where the page's scripts can't reach. */
export async function evaluateIsolated(cdp: CDPSession, expression: string, awaitPromise = false): Promise<unknown> {
  const evaluate = async () => cdp.send("Runtime.evaluate", { expression, contextId: await isolatedWorld(cdp), returnByValue: true, awaitPromise });
  let response;
  try {
    response = await evaluate();
  } catch {
    // The world went with the document it was made in: make one in the new document and try once more.
    worlds.delete(cdp);
    response = await evaluate();
  }
  if (response.exceptionDetails) throw new Error(`reading the state failed: ${response.exceptionDetails.text}`);
  return response.result.value;
}

async function pageFacts(cdp: CDPSession, samples = TEXT_SAMPLES): Promise<PageFacts> {
  return (await evaluateIsolated(cdp, readFacts(samples))) as PageFacts;
}

/**
 * Measures whether the page is in `state`: the layout width and height the zoom gives, the device
 * pixel ratio equal to the zoom, and the spacing on sample text. Text whose own `!important` rules
 * keep their spacing, or a page with no text to read, means "not reached": a result from that page
 * in that state is inconclusive, never a pass.
 */
export async function stateReached(page: Page, state: RunState): Promise<StateCheck> {
  const cdp = await page.context().newCDPSession(page);
  let facts: PageFacts;
  try {
    facts = await pageFacts(cdp);
  } finally {
    await cdp.detach().catch(() => undefined);
  }
  const problems = layoutProblems(facts, state);
  const measured: StateCheck["measured"] = { innerWidth: facts.innerWidth, innerHeight: facts.innerHeight, devicePixelRatio: facts.devicePixelRatio };
  if (state.textSpacing) {
    const spacing = state.textSpacing;
    const matching = facts.samples.filter((sample) => sampleMatches(sample, spacing)).length;
    measured.textSamples = facts.samples.length;
    measured.textSamplesMatching = matching;
    if (facts.samples.length === 0) problems.push("the page has no visible text to measure the spacing on");
    else if (matching < facts.samples.length) problems.push(`${facts.samples.length - matching} of ${facts.samples.length} text samples kept their own spacing`);
  }
  return { reached: problems.length === 0, measured, problems };
}
