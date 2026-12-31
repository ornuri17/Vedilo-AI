// The motion-watch probe (decision #195) on pages built in the test: infinite and long animations,
// Web Animations, marquees and text that updates by itself are each read; a short animation, a paused
// one, a hover-started one and one only under prefers-reduced-motion: reduce are not; the section and
// its controls are counted; texts are scrubbed; and the probe sends no input and changes nothing on
// the page. Most watches here are shortened; the plan probe's own 5.5 s is checked once.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment, MotionWatchProbe } from "@ally-ai/shared";
import { MAX_MOTION_ANIMATIONS, MemoryEvidenceStore, MOTION_WINDOW_MS, observeMotion, watchMotion, type ObserveContext } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "motion-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const SHORT = { windowMs: 1_500 };

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

async function watch(body: string, options = SHORT): Promise<MotionWatchProbe> {
  const { page, close } = await openHtml(browser, body);
  try {
    return (await watchMotion(page, options)).probe;
  } finally {
    await close();
  }
}

const spin = `<style>@keyframes spin { to { transform: rotate(360deg) } } .spin { display: inline-block; width: 40px; height: 40px; background: #345; animation: spin 1s linear infinite }</style>`;
/** Text that changes every `ms` by itself, in `container`. */
const rotating = (ms: number, container = `<section aria-label="News"><p id="slide">Slide 1</p></section>`) =>
  `${container}<script>let n = 1; setInterval(() => { n += 1; document.getElementById("slide").textContent = "Slide " + n; }, ${ms});</script>`;

describe("motion-watch: animations", () => {
  it("reads an infinite CSS animation that keeps running, with its section and no control", async () => {
    const probe = await watch(`${spin}<main><div class="spin" role="img" aria-label="Loading"></div></main>`);
    expect(probe.animations).toHaveLength(1);
    const [animation] = probe.animations;
    expect(animation).toMatchObject({ type: "css-animation", name: "spin", properties: ["transform"], infinite: true, remainingMs: null, visible: true, stillRunning: true, section: "main", controls: 0 });
    expect(animation!.key).toBeDefined();
    expect(probe.animationsNotRead).toBe(0);
  });

  it("reads an animation due to end more than 5 s later, and leaves out one that ends within 5 s", async () => {
    const style = `<style>@keyframes slide { to { transform: translateX(200px) } } .long { animation: slide 8s linear 1 } .short { animation: slide 2s linear 1 }</style>`;
    const probe = await watch(`${style}<p class="long">Long</p><p class="short">Short</p>`);
    expect(probe.animations).toHaveLength(1);
    expect(probe.animations[0]).toMatchObject({ infinite: false, stillRunning: true, section: "body" });
    expect(probe.animations[0]!.remainingMs).toBeGreaterThan(5_000);
    expect(probe.animations[0]!.remainingMs).toBeLessThanOrEqual(8_000);
  });

  it("leaves out a paused animation, a hover-started one and one only under prefers-reduced-motion: reduce", async () => {
    const style = `<style>@keyframes pulse { 50% { opacity: .2 } }
      .paused { animation: pulse 1s infinite; animation-play-state: paused }
      .hover:hover { animation: pulse 1s infinite }
      @media (prefers-reduced-motion: reduce) { .reduce { animation: pulse 1s infinite } }</style>`;
    const probe = await watch(`${style}<p class="paused">Paused</p><button class="hover">Hover me</button><p class="reduce">Reduce</p>`);
    expect(probe.animations).toEqual([]);
  });

  it("reads a Web Animation and a CSS animation on a pseudo-element", async () => {
    const style = `<style>@keyframes blink { 50% { opacity: 0 } } .dot::after { content: "•"; animation: blink 1s step-end infinite }</style>`;
    const script = `<script>document.getElementById("w").animate([{ transform: "none" }, { transform: "translateY(10px)" }], { duration: 700, iterations: Infinity });</script>`;
    const probe = await watch(`${style}<p class="dot">New</p><p id="w">Bounce</p>${script}`);
    expect(probe.animations.map((animation) => [animation.type, animation.pseudoElement ?? null, animation.properties])).toEqual([
      ["css-animation", "::after", ["opacity"]],
      ["web-animation", null, ["transform"]],
    ]);
  });

  it("marks an animation whose target isn't shown", async () => {
    const probe = await watch(`${spin}<div class="spin" style="visibility:hidden"></div><div style="position:absolute;left:-9999px"><div class="spin"></div></div>`);
    expect(probe.animations.map((animation) => animation.visible)).toEqual([false, false]);
  });

  it("marks one a script paused during the watch as not still running", async () => {
    const probe = await watch(`${spin}<div class="spin" id="s"></div><script>setTimeout(() => document.getAnimations()[0].pause(), 300);</script>`);
    expect(probe.animations.map((animation) => animation.stillRunning)).toEqual([false]);
  });

  it("counts the controls in the moving thing's section, and only there", async () => {
    const probe = await watch(`${spin}<section aria-label="Promo"><div class="spin"></div><button>Pause</button></section><nav aria-label="Main"><a href="/a">A</a><a href="/b">B</a></nav>`);
    expect(probe.animations.map(({ section, controls }) => [section, controls])).toEqual([["section", 1]]);
  });

  it(`reads at most ${MAX_MOTION_ANIMATIONS} animations and counts the rest`, async () => {
    const probe = await watch(`${spin}${'<span class="spin"></span>'.repeat(MAX_MOTION_ANIMATIONS + 7)}`);
    expect(probe.animations).toHaveLength(MAX_MOTION_ANIMATIONS);
    expect(probe.animationsNotRead).toBe(7);
  });
});

describe("motion-watch: marquees", () => {
  it("reads a marquee as moving, and one that doesn't scroll as not moving", async () => {
    const probe = await watch(`<main><marquee>Big sale today</marquee><marquee scrollamount="0">Still</marquee></main>`);
    expect(probe.marquees.map(({ visible, moving, moved, section }) => ({ visible, moving, moved, section }))).toEqual([
      { visible: true, moving: true, moved: true, section: "main" },
      { visible: true, moving: false, moved: false, section: "main" },
    ]);
    expect(probe.marquees[0]!.key).toBeDefined();
    // Its motion isn't in document.getAnimations().
    expect(probe.animations).toEqual([]);
  });
});

describe("motion-watch: text that updates by itself", () => {
  it("counts each interval in which a region's text changed, and keeps its texts scrubbed and cut", async () => {
    const probe = await watch(rotating(400));
    expect(probe.regions).toHaveLength(1);
    const [region] = probe.regions;
    expect(region).toMatchObject({ role: "paragraph", name: "", visible: true, section: "section", controls: 0 });
    expect(region!.changes).toBeGreaterThanOrEqual(2);
    expect(region!.texts[0]).toBe("Slide 1");
    expect(region!.texts.length).toBeGreaterThanOrEqual(2);
    expect(region!.texts.length).toBeLessThanOrEqual(3);
    expect(probe.reads).toBe(4);

    const secret = await watch(`<p id="slide">Write to jane.doe@example.com</p><script>setTimeout(() => { document.getElementById("slide").textContent = "Code 4815162 for jane.doe@example.com ${"x".repeat(100)}"; }, 200);</script>`);
    expect(secret.regions.map((entry) => entry.changes)).toEqual([1]);
    expect(secret.regions[0]!.texts[0]).toBe("Write to [email]");
    expect(secret.regions[0]!.texts[1]).toMatch(/^Code \[code\] for \[email\] x+…$/);
    expect(JSON.stringify(secret)).not.toContain("example.com");
  });

  it("counts a change made once as one", async () => {
    const probe = await watch(`<main><p id="slide">Loading…</p></main><script>setTimeout(() => { document.getElementById("slide").textContent = "Ready"; }, 200);</script>`);
    expect(probe.regions.map(({ changes, texts }) => [changes, texts])).toEqual([[1, ["Loading…", "Ready"]]]);
  });

  it("finds nothing on a page whose text stays", async () => {
    const probe = await watch(`<main><h1>Sign up</h1><p>Welcome</p></main>`);
    expect(probe.regions).toEqual([]);
    expect(probe.marquees).toEqual([]);
    expect(probe.animations).toEqual([]);
  });
});

describe("motion-watch: no input and no change", () => {
  it("sends no input, adds nothing to the page and leaves the motion running", async () => {
    // mousemove, pointermove and their over events are left out: Chromium sends them by itself when content moves
    // under the resting pointer (decision 0048). A press, click, key, wheel, touch or focus still shows up.
    const listen = `<script>window.seen = []; for (const type of ["keydown", "keyup", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "wheel", "focusin", "touchstart"]) addEventListener(type, (event) => seen.push(event.type), true);</script>`;
    const { page, close } = await openHtml(browser, `${spin}<main><div class="spin"></div><marquee>Moving</marquee><input aria-label="Email"></main>${listen}`);
    try {
      const html = () => page.evaluate(() => document.documentElement.outerHTML);
      const globals = () => page.evaluate(() => Object.getOwnPropertyNames(window).sort());
      const before = { html: await html(), globals: await globals(), focused: await page.evaluate(() => document.activeElement?.localName) };
      const probe = (await watchMotion(page, SHORT)).probe;
      expect(probe.animations).toHaveLength(1);
      expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
      expect(await html()).toBe(before.html);
      expect(await globals()).toEqual(before.globals);
      expect(await page.evaluate(() => document.activeElement?.localName)).toBe(before.focused);
      expect(await page.evaluate(() => document.getAnimations().map((animation) => animation.playState))).toEqual(["running"]);
    } finally {
      await close();
    }
  });
});

describe("the motion-watch plan probe", () => {
  it(`watches for ${MOTION_WINDOW_MS / 1000} s and keeps its result as the step's evidence`, { timeout: 30_000 }, async () => {
    const { page, close } = await openHtml(browser, `${spin}<main><div class="spin"></div></main>${rotating(1_000)}`);
    try {
      const evidence = new MemoryEvidenceStore("run_motion_test");
      const context: ObserveContext = { runId: "run_motion_test", flowId: "f", scenario: "initial-state", evidence, environment: ENVIRONMENT, steps: 0 };
      const started = Date.now();
      const { observation } = await observeMotion(page, context);
      const took = Date.now() - started;
      const [probe] = observation.browser.probes as MotionWatchProbe[];
      expect(probe!.kind).toBe("motion-watch");
      expect(probe!.windowMs).toBeGreaterThanOrEqual(MOTION_WINDOW_MS);
      expect(took).toBeLessThan(MOTION_WINDOW_MS + 2_000);
      expect(probe!.reads).toBe(12);
      expect(probe!.animations.map((animation) => animation.stillRunning)).toEqual([true]);
      expect(probe!.regions[0]!.changes).toBeGreaterThanOrEqual(4);
      expect(observation.context.stepId).toBe("s1");
      expect(observation.browser.evidence.map((ref) => ref.ref)).toEqual(["run_motion_test/tree_diff/f-s1-after.json", "run_motion_test/tree_diff/f-s1-motion.json"]);
      expect(probe!.evidence.map((ref) => ref.ref)).toEqual(["run_motion_test/tree_diff/f-s1-motion.json"]);
    } finally {
      await close();
    }
  });
});
