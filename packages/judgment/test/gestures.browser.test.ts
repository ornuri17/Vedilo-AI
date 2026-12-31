// The 2.5.4 check and the 2.5.1 and 2.5.7 candidates (decision #198) end to end: pages built in the
// test, read by the real view-facts and device-motion probes. Then every benchmark fixture page, read
// only (nothing in fixtures/ is edited): the check gives no failure and nothing for a person on any,
// and two runs give byte-identical facts, results and candidates. The rule isn't in kb/rules yet, so
// it is defined here.

import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore, observeDeviceMotion, observeViewFacts, type ObserveContext } from "@ally-ai/capture";
import type { Environment, Observation, Rule } from "@ally-ai/shared";
import { fixturePageIds, FIXTURES_DIR, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import { draggingCandidates, gestureCandidates, motionActuation } from "../src/checks/gestures.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://gestures.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "gesture-checks-test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });
const FAST = { stepMs: 40, loadQuietMs: 200, afterMs: 200 };

const RULE: Rule = {
  id: motionActuation.ruleId, version: 1, wcag: ["2.5.4"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { pass: ["nothing listens for device motion"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the page responds to motion"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => browser?.close());

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

/** Opens `body` (or a fixture's files, by path) on a context route, so a fresh tab of the context loads it too. */
async function withPage<T>(url: string, body: string | null, use: (page: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport, locale: "en-US", timezoneId: "UTC" });
  await context.route(`${new URL(url).origin}/**`, (route) => {
    if (body !== null) return route.fulfill({ status: 200, contentType: TYPES[".html"], body });
    const file = join(FIXTURES_DIR, new URL(route.request().url()).pathname);
    if (!existsSync(file)) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({ status: 200, contentType: TYPES[extname(file)] ?? "application/octet-stream", body: readFileSync(file) });
  });
  const page = await context.newPage();
  await page.goto(url);
  try {
    return await use(page);
  } finally {
    await context.close();
  }
}

const NONE = { devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 };
const doc = (body: string) => `<!doctype html><html lang="en"><head><title>Gestures</title></head><body><main>${body}</main></body></html>`;
const verdicts = (observations: Observation[]) => motionActuation.run(observations, RULE).map((entry) => entry.verdict);

describe("2.5.4 on built pages", () => {
  it("passes a page with no motion listener, from the view facts and from the probe", async () => {
    await withPage(`${ORIGIN}/`, doc(`<button>Save</button><script>addEventListener("touchstart", () => {});</script>`), async (page) => {
      const facts = (await observeViewFacts(page, contextFor("pass"), { resampleMs: 0 })).observation;
      const probed = (await observeDeviceMotion(page, contextFor("pass"), FAST)).observation;
      expect(verdicts([facts])).toEqual(["pass"]);
      expect(verdicts([probed])).toEqual(["pass"]);
    });
  });

  it("is inconclusive on a page whose devicemotion handler changes it (shake to undo)", async () => {
    const page = doc(`<p id="out">Draft saved</p><script>
      let last = null;
      addEventListener("devicemotion", (event) => { const x = event.accelerationIncludingGravity && event.accelerationIncludingGravity.x; if (x !== null && last !== null && Math.abs(x - last) > 15) document.getElementById("out").textContent = "Undone"; last = x; });
    </script>`);
    await withPage(`${ORIGIN}/`, page, async (page) => {
      const facts = (await observeViewFacts(page, contextFor("shake"), { resampleMs: 0 })).observation;
      const probed = (await observeDeviceMotion(page, contextFor("shake"), FAST)).observation;
      expect(facts.browser.facts?.listeners?.motion).toEqual({ devicemotion: 1, deviceorientation: 0, deviceorientationabsolute: 0 });
      const results = motionActuation.run([facts, probed], RULE);
      expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive"]);
      expect(results[0]!.observed).toContain("changed the page");
    });
  });

  it("is inconclusive, never a pass, on a page whose only motion listener is in a frame (shake to undo in a frame)", async () => {
    const framed = doc(`<p>Top</p><iframe title="Editor" srcdoc="<p id=out>Draft saved</p><script>addEventListener('devicemotion', () => {})</script>"></iframe>`);
    await withPage(`${ORIGIN}/`, framed, async (page) => {
      await page.waitForTimeout(200);
      const facts = (await observeViewFacts(page, contextFor("frame"), { resampleMs: 0 })).observation;
      const probed = (await observeDeviceMotion(page, contextFor("frame"), FAST)).observation;
      for (const observation of [facts, probed]) {
        const [entry, ...rest] = motionActuation.run([observation], RULE);
        expect(rest).toEqual([]);
        expect(entry).toMatchObject({ verdict: "inconclusive", observed: "the window has no devicemotion, deviceorientation or deviceorientationabsolute listener, but the windows of its frames have 1 devicemotion listener, and no motion was sent to them" });
      }
    });
  });

  it("lists a draggable element and a multi-touch listener as candidates, never as a verdict", async () => {
    const body = doc(`<ul><li draggable="true">Task one</li></ul><div id="map" role="application" aria-label="Map" style="width: 200px; height: 100px"></div><script>
      const map = document.getElementById("map"); map.addEventListener("touchstart", () => {}); map.addEventListener("touchmove", () => {}); map.addEventListener("gesturechange", () => {});
    </script>`);
    await withPage(`${ORIGIN}/`, body, async (page) => {
      const observation = (await observeViewFacts(page, contextFor("candidates"), { resampleMs: 0 })).observation;
      const listeners = observation.browser.facts!.listeners!;
      expect(gestureCandidates(listeners).map((candidate) => [candidate.role, candidate.reasons])).toEqual([["application", ["touch", "gesture-events", "path"]]]);
      expect(draggingCandidates(listeners).map((candidate) => [candidate.role, candidate.reasons])).toEqual([["listitem", ["draggable"]], ["application", ["pointer-move"]]]);
      expect(verdicts([observation])).toEqual(["pass"]);
    });
  });
});

const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

/** The listener facts, the probe, every result of the check and the candidates on one fixture, as JSON. */
async function fixtureResults(id: string): Promise<string> {
  return withPage(`${FIXTURE_ORIGIN}/${id}/index.html`, null, async (page) => {
    const html = await page.content();
    const facts = (await observeViewFacts(page, contextFor(id), { resampleMs: 100 })).observation;
    const probed = (await observeDeviceMotion(page, contextFor(id), FAST)).observation;
    // Read only: the page is the same after both probes.
    expect(await page.content(), id).toBe(html);
    const listeners = facts.browser.facts!.listeners!;
    const results = motionActuation.run([facts], RULE).concat(motionActuation.run([probed], RULE)).map((entry) => ({ verdict: entry.verdict, observed: entry.observed }));
    return JSON.stringify({ listeners, probe: probed.browser.probes, results, gestures: gestureCandidates(listeners), dragging: draggingCandidates(listeners) });
  });
}

describe("2.5.4 over every fixture page, read only", () => {
  it("lists every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it(`gives no failure and nothing for a person on any of the ${FIXTURE_IDS.length} pages, and reads the same on a second run`, { timeout: 600_000 }, async () => {
    const first = new Map<string, string>();
    for (const id of FIXTURE_IDS) first.set(id, await fixtureResults(id));
    // Anything here needs a look before the rule lands (decision 0007 if a frozen fixture fails it).
    for (const [id, json] of first) {
      const { listeners, probe, results, gestures, dragging } = JSON.parse(json);
      expect(results.map((entry: { verdict: string }) => entry.verdict), id).toEqual(["pass", "pass"]);
      // Every frame's window is read (fx-34 and fx-35 have frames), and none listens for motion.
      const { frames } = listeners.frameMotion;
      const frameMotion = { frames, read: frames, motion: NONE };
      expect(probe, id).toEqual([{ kind: "device-motion", listeners: NONE, frameMotion, outcome: "no-listener", sensorsUsed: [], evidence: [] }]);
      // No fixture listens for a gesture, a drag or motion, or marks anything draggable.
      expect({ listeners, gestures, dragging }, id).toEqual({ listeners: { motion: NONE, frameMotion, windowTypes: [], nodes: [], nodesNotRead: 0, nodesInFrames: 0 }, gestures: [], dragging: [] });
    }
    for (const [id, json] of first) expect(await fixtureResults(id), id).toBe(json);
  });
});
