// The device-motion probe (decision #198) on pages built here. The page is routed on the browser
// context, as the run's own contexts are, so the probe's fresh tab loads it too. Each page writes
// what it heard to an in-page log only for the test to read; the probe never reads it.

import type { Browser, BrowserContext, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@ally-ai/shared";
import { frameMotionListeners, MemoryEvidenceStore, observeDeviceMotion, type ObserveContext } from "../src/index.ts";
import { clearReadings, emulateMotion, MOTION_SEQUENCE, motionListeners, overriddenSensors, permissionStates } from "../src/device-motion.ts";
import { launch } from "./helpers.ts";

const ORIGIN = "https://motion.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "device-motion-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const FAST = { stepMs: 40, loadQuietMs: 200, afterMs: 200 };

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

/** Opens `body` at ORIGIN/; `frames` serves other pages, by path, for the page's frames. */
async function open(body: string, setup: (context: BrowserContext) => Promise<void> = async () => {}, frames: Record<string, string> = {}): Promise<{ page: Page; context: BrowserContext; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport });
  await setup(context);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Motion</title></head><body>${body}</body></html>`;
  await context.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: frames[new URL(route.request().url()).pathname] ?? html }));
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  return { page, context, close: () => context.close() };
}

const NONE = { devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 };
const NO_FRAMES = { frames: 0, read: 0, motion: NONE };
const observeContext = (): ObserveContext => ({ runId: "run_motion", flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore("run_motion"), environment: ENVIRONMENT, steps: 0 });

// Pages that respond to motion, as real ones do: a shake that undoes, a tilt that scrolls a level.
const SHAKE_TO_UNDO = `<main><p id="out">Draft saved</p></main><script>
  window.heard = [];
  let last = null;
  addEventListener("devicemotion", (event) => {
    const x = event.accelerationIncludingGravity && event.accelerationIncludingGravity.x;
    window.heard.push(x);
    if (x !== null && last !== null && Math.abs(x - last) > 15) document.getElementById("out").textContent = "Undone";
    last = x;
  });
</script>`;
const TILT_TO_SCROLL = `<main><p id="out">Level 1</p></main><script>
  addEventListener("deviceorientation", (event) => { if (event.beta !== null && event.beta > 30) document.getElementById("out").textContent = "Level 2"; });
</script>`;

describe("observeDeviceMotion", () => {
  it("sends nothing on a page with no motion listener, and says so", async () => {
    const { page, context, close } = await open(`<main><p>Hello</p></main><script>addEventListener("touchstart", () => {});</script>`);
    try {
      const { observation } = await observeDeviceMotion(page, observeContext(), FAST);
      expect(observation.browser.probes).toEqual([{ kind: "device-motion", listeners: NONE, frameMotion: NO_FRAMES, outcome: "no-listener", sensorsUsed: [], evidence: [] }]);
      expect(context.pages()).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it("records the motion listeners of the page's frames' windows at every depth, when only a frame listens", async () => {
    const { page, close } = await open(`<main><p>Top</p><iframe src="/game"></iframe><iframe srcdoc="<p>Ad</p>"></iframe></main>`, undefined, {
      "/game": `<script>addEventListener("devicemotion", () => {}); addEventListener("devicemotion", () => {});</script><iframe srcdoc="<script>addEventListener('deviceorientation', () => {})</script>"></iframe>`,
    });
    try {
      await page.waitForTimeout(200);
      const { observation } = await observeDeviceMotion(page, observeContext(), FAST);
      expect(observation.browser.probes).toEqual([{ kind: "device-motion", listeners: NONE, frameMotion: { frames: 3, read: 3, motion: { devicemotion: 2, deviceorientation: 1, deviceorientationabsolute: 0 } }, outcome: "no-listener", sensorsUsed: [], evidence: [] }]);
    } finally {
      await close();
    }
  });

  it("finds that a shake changes the page, and leaves the page under test as it was", async () => {
    const { page, context, close } = await open(SHAKE_TO_UNDO);
    try {
      const before = await permissionStates(page);
      const { observation } = await observeDeviceMotion(page, observeContext(), FAST);
      const probe = observation.browser.probes[0]!;
      expect(probe).toMatchObject({ kind: "device-motion", listeners: { devicemotion: 1 }, outcome: "changed", sensorsUsed: ["accelerometer", "linear-acceleration", "gyroscope"], changes: { added: 1, removed: 1, changed: 0, navigated: false } });
      expect(probe.kind === "device-motion" && probe.evidence).toHaveLength(1);
      // The page under test heard only Chromium's one "no sensor" event at load, and is unchanged.
      expect(await page.evaluate(() => (window as unknown as { heard: unknown[] }).heard)).toEqual([null]);
      expect(await page.textContent("#out")).toBe("Draft saved");
      expect(context.pages()).toEqual([page]);
      expect(await permissionStates(page)).toEqual(before);
    } finally {
      await close();
    }
  });

  it("finds that a tilt changes the page", async () => {
    const { page, close } = await open(TILT_TO_SCROLL);
    try {
      const probe = (await observeDeviceMotion(page, observeContext(), FAST)).observation.browser.probes[0]!;
      // A new text is a new node: "Level 1" goes, "Level 2" comes.
      expect(probe).toMatchObject({ outcome: "changed", sensorsUsed: ["relative-orientation"], changes: { added: 1, removed: 1 } });
    } finally {
      await close();
    }
  });

  it("is unchanged when the listener does nothing the tree shows", async () => {
    const { page, close } = await open(`<main><p>Analytics only</p></main><script>addEventListener("devicemotion", () => {});</script>`);
    try {
      expect((await observeDeviceMotion(page, observeContext(), FAST)).observation.browser.probes[0]).toMatchObject({ outcome: "unchanged" });
    } finally {
      await close();
    }
  });

  it("doesn't count what the page changes by itself (a ticking clock, a banner after load) as the motion's change", async () => {
    const { page, close } = await open(`<main><p id="clock">0</p><div id="slot"></div></main><script>
      addEventListener("devicemotion", () => {});
      let n = 0; setInterval(() => (document.getElementById("clock").textContent = String(++n)), 50);
    </script>`);
    try {
      expect((await observeDeviceMotion(page, observeContext(), FAST)).observation.browser.probes[0]).toMatchObject({ outcome: "unchanged" });
    } finally {
      await close();
    }
  });

  // Chromium keeps the three as one "sensors" permission: granting one grants all three.
  it("puts a permission the run had granted back as granted, and one it had denied back as denied", async () => {
    const granted = await open(SHAKE_TO_UNDO, (context) => context.grantPermissions(["accelerometer"], { origin: ORIGIN }));
    try {
      expect(await permissionStates(granted.page)).toEqual(["granted", "granted", "granted"]);
      expect((await observeDeviceMotion(granted.page, observeContext(), FAST)).observation.browser.probes[0]).toMatchObject({ outcome: "changed" });
      expect(await permissionStates(granted.page)).toEqual(["granted", "granted", "granted"]);
    } finally {
      await granted.close();
    }
    const { page, context, close } = await open(SHAKE_TO_UNDO);
    try {
      const cdp = await context.newCDPSession(page);
      const { targetInfo } = await cdp.send("Target.getTargetInfo");
      for (const name of ["accelerometer", "gyroscope", "magnetometer"]) await cdp.send("Browser.setPermission", { permission: { name }, setting: "denied", origin: ORIGIN, browserContextId: targetInfo.browserContextId! });
      expect(await permissionStates(page)).toEqual(["denied", "denied", "denied"]);
      await observeDeviceMotion(page, observeContext(), FAST);
      expect(await permissionStates(page)).toEqual(["denied", "denied", "denied"]);
    } finally {
      await close();
    }
  });

  // Page content is data: a page that answers its own permission queries chooses neither what is
  // restored nor whether the probe throws.
  it("reads and restores the real permission states when the page replaces navigator.permissions.query", async () => {
    const { page, close } = await open(`${SHAKE_TO_UNDO}<script>
      let n = 0; navigator.permissions.query = async () => ({ state: n++ % 2 ? "denied" : "granted" });
    </script>`);
    try {
      expect(await page.evaluate(() => navigator.permissions.query({ name: "accelerometer" as PermissionName }).then((status) => status.state))).toBe("granted");
      expect(await permissionStates(page)).toEqual(["prompt", "prompt", "prompt"]);
      expect((await observeDeviceMotion(page, observeContext(), FAST)).observation.browser.probes[0]).toMatchObject({ outcome: "changed" });
      expect(await permissionStates(page)).toEqual(["prompt", "prompt", "prompt"]);
    } finally {
      await close();
    }
  });

  it("says when the page loaded again starts no sensor (a listener added after input)", async () => {
    const { page, close } = await open(`<main><button id="go">Start</button></main><script>
      // localStorage is shared by the context's tabs: only the first load listens.
      if (!localStorage.getItem("loaded")) { localStorage.setItem("loaded", "1"); addEventListener("devicemotion", () => {}); }
    </script>`);
    try {
      expect(await motionListeners(page)).toMatchObject({ devicemotion: 1 });
      expect((await observeDeviceMotion(page, observeContext(), FAST)).observation.browser.probes[0]).toMatchObject({ outcome: "not-delivered", sensorsUsed: [] });
    } finally {
      await close();
    }
  });
});

describe("the readings are cleared", () => {
  it("clearReadings leaves no sensor overridden, which the browser confirms; before it, all five are", async () => {
    const { page, context, close } = await open(SHAKE_TO_UNDO);
    try {
      const cdp = await context.newCDPSession(page);
      for (const type of ["accelerometer", "linear-acceleration", "gyroscope", "relative-orientation", "absolute-orientation"]) await cdp.send("Emulation.setSensorOverrideEnabled", { enabled: true, type: type as "accelerometer" });
      expect(await overriddenSensors(cdp)).toHaveLength(5);
      await clearReadings(cdp);
      expect(await overriddenSensors(cdp)).toEqual([]);
    } finally {
      await close();
    }
  });

  it("a page that listens after the probe hears no reading: nothing is left set in the context", async () => {
    const { page, context, close } = await open(SHAKE_TO_UNDO);
    try {
      await emulateMotion(page, await motionListeners(page), await frameMotionListeners(page), FAST);
      const later = await context.newPage();
      await later.goto(`${ORIGIN}/`);
      await later.waitForTimeout(MOTION_SEQUENCE.length * FAST.stepMs);
      expect(await later.evaluate(() => (window as unknown as { heard: unknown[] }).heard)).toEqual([null]);
    } finally {
      await close();
    }
  });
});
