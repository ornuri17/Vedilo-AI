// The clock-advance probe (decision #103) on pages built in the test: a script redirect, a "session
// ended" dialog, an alert's text, a browser alert and a field cleared by a timer are each reported
// with the elapsed fake time; a page with no timer is clean at 20 h, and a timer past 20 h is never
// reached. The page under test is never touched, no URL is kept, texts are scrubbed, and every
// fixture page runs without a failure or a change.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@vedilo/shared";
import { advanceClock, CLOCK_CHECKPOINTS_MS, CLOCK_LIMIT_MS, MemoryEvidenceStore, observeClock, type FreshPage, type ObserveContext } from "../src/index.ts";
import { launch, openHtml, ORIGIN } from "./helpers.ts";

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "clock-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** Opens `body` in a context of its own each time, as the run's opener does. */
const opener = (body: string) => (): Promise<FreshPage> => openHtml(browser, body);
const later = (ms: number, script: string) => `<script>setTimeout(() => { ${script} }, ${ms});</script>`;

describe("clock-advance on pages built in the test", () => {
  it("looks at 1, 5, 20, 60 and 120 minutes, then every 2 hours, and never past 20 hours", () => {
    expect(CLOCK_CHECKPOINTS_MS.map((ms) => ms / MINUTE)).toEqual([1, 5, 20, 60, 120, 240, 360, 480, 600, 720, 840, 960, 1080, 1200]);
    expect(Math.max(...CLOCK_CHECKPOINTS_MS)).toBe(CLOCK_LIMIT_MS);
    expect(CLOCK_LIMIT_MS).toBe(20 * HOUR);
  });

  it("reports a script redirect after 2 minutes as a navigation at 5 minutes, and keeps no URL", { timeout: 60_000 }, async () => {
    const probe = await advanceClock(opener(`<h1>Your basket</h1>${later(2 * MINUTE, 'location.href = "/timed-out?reason=idle";')}`));
    expect(probe).toMatchObject({ kind: "time-limit", stopped: "change", elapsedMs: 5 * MINUTE, sinceMs: 1 * MINUTE, changes: [{ kind: "navigation", sameOrigin: true }] });
    expect(probe.diff).toBeUndefined();
    expect(JSON.stringify(probe)).not.toMatch(/capture\.test|timed-out|idle/);
  });

  it("reports a \"session ended\" dialog after 15 minutes at 20 minutes, with its text and controls", { timeout: 60_000 }, async () => {
    const page = `<h1>Account</h1>
      <dialog id="ended" aria-labelledby="ended-title"><h2 id="ended-title">Session ended</h2>
        <p>Your session has ended. We sent a link to someone@example.com.</p><button>Sign in again</button></dialog>
      ${later(15 * MINUTE, "ended.showModal();")}`;
    const probe = await advanceClock(opener(page));
    expect(probe).toMatchObject({ stopped: "change", elapsedMs: 20 * MINUTE, sinceMs: 5 * MINUTE });
    expect(probe.changes).toHaveLength(1);
    expect(probe.changes[0]).toMatchObject({ kind: "dialog", role: "dialog", name: "Session ended", controls: [{ role: "button", name: "Sign in again" }] });
    const text = (probe.changes[0] as { text: string }).text;
    expect(text).toContain("Your session has ended.");
    // Scrubbed: the address in the dialog is masked.
    expect(text).toContain("[email]");
    expect(JSON.stringify(probe)).not.toContain("someone@example.com");
    expect(probe.diff?.added.length).toBeGreaterThan(0);
  });

  it("reports a field cleared by a timer, with its role and name", { timeout: 60_000 }, async () => {
    const page = `<label>Notes <input id="notes" value="Half-written reply"></label><label>Other <input value="Stays"></label>${later(45 * MINUTE, 'notes.value = "";')}`;
    const probe = await advanceClock(opener(page));
    expect(probe).toMatchObject({ stopped: "change", elapsedMs: 60 * MINUTE, sinceMs: 20 * MINUTE, changes: [{ kind: "field-cleared", role: "textbox", name: "Notes" }] });
    expect(probe.diff?.changed.some((entry) => entry.fields.includes("value"))).toBe(true);
  });

  it("reports an alert whose text appears, and a browser alert, which it dismisses", { timeout: 60_000 }, async () => {
    const region = await advanceClock(opener(`<div role="alert" id="warn"></div><p>Form</p>${later(3 * MINUTE, 'warn.textContent = "You will be signed out in 2 minutes.";')}`));
    expect(region).toMatchObject({ stopped: "change", elapsedMs: 5 * MINUTE, changes: [{ kind: "dialog", role: "alert", text: "You will be signed out in 2 minutes." }] });

    const native = await advanceClock(opener(`<p>Form</p>${later(90 * MINUTE, 'alert("Your session expired."); document.title = "after";')}`));
    expect(native).toMatchObject({ stopped: "change", elapsedMs: 120 * MINUTE, sinceMs: 60 * MINUTE, changes: [{ kind: "native-dialog", type: "alert", message: "Your session expired." }] });
  });

  it("reports a page with no timer clean at 20 hours", { timeout: 60_000 }, async () => {
    const probe = await advanceClock(opener(`<h1>Plain page</h1><label>Name <input value="Ada"></label><button>Save</button>`));
    expect(probe).toEqual({ kind: "time-limit", stopped: "limit", elapsedMs: 20 * HOUR, sinceMs: 20 * HOUR, changes: [], evidence: [] });
  });

  it("pauses the clock when every pause reaches the page after its margin has passed, as on a loaded runner (#212)", { timeout: 60_000 }, async () => {
    // Each pause is held back 500 ms in Node after its target is taken, past the 250 ms margin, so
    // the page's flowing clock is beyond the first target when the command arrives.
    let pauses = 0;
    const slowPause = (body: string) => async (): Promise<FreshPage> => {
      const fresh = await openHtml(browser, body);
      const clock = fresh.page.context().clock;
      const pauseAt = clock.pauseAt.bind(clock);
      clock.pauseAt = async (time) => {
        const until = Date.now() + 500;
        while (Date.now() < until);
        pauses += 1;
        return pauseAt(time);
      };
      return fresh;
    };
    const plain = await advanceClock(slowPause(`<h1>Plain page</h1><label>Name <input value="Ada"></label>`));
    expect(plain).toEqual({ kind: "time-limit", stopped: "limit", elapsedMs: 20 * HOUR, sinceMs: 20 * HOUR, changes: [], evidence: [] });
    // The first pause found its target behind the page's clock, and the second didn't.
    expect(pauses).toBe(2);

    const redirect = await advanceClock(slowPause(`<h1>Your basket</h1>${later(2 * MINUTE, 'location.href = "/timed-out";')}`));
    expect(redirect).toMatchObject({ stopped: "change", elapsedMs: 5 * MINUTE, sinceMs: 1 * MINUTE, changes: [{ kind: "navigation", sameOrigin: true }] });
  });

  it("ignores a timer that only changes text, and stops at 20 hours: a timer at 20.5 h is never reached", { timeout: 60_000 }, async () => {
    const page = `<p id="clock">0</p><div role="dialog" aria-label="Late" id="late" hidden>Late</div>
      <script>let ticks = 0; setInterval(() => { clock.textContent = String(++ticks); }, 1000);</script>
      ${later(20.5 * HOUR, "late.hidden = false;")}`;
    const probe = await advanceClock(opener(page));
    expect(probe).toMatchObject({ stopped: "limit", elapsedMs: 20 * HOUR, changes: [] });

    const justIn = await advanceClock(opener(`<div role="dialog" aria-label="Late" id="late" hidden>Late</div>${later(19 * HOUR, "late.hidden = false;")}`));
    expect(justIn).toMatchObject({ stopped: "change", elapsedMs: 20 * HOUR, sinceMs: 18 * HOUR, changes: [{ kind: "dialog", name: "Late" }] });
  });

  it("never touches the page under test: its clock, its fields and its context stay as they were", { timeout: 60_000 }, async () => {
    const body = `<label>Notes <input id="notes" value="Typed by the test"></label><p id="count">0</p>
      <script>let n = 0; setInterval(() => { count.textContent = String(++n); }, 50);</script>${later(2 * MINUTE, 'notes.value = "";')}`;
    const original = await openHtml(browser, body);
    try {
      const pagesBefore = original.page.context().pages().length;
      const context: ObserveContext = { runId: "run_clock", flowId: "f1", scenario: "initial-state", evidence: new MemoryEvidenceStore("run_clock"), environment: ENVIRONMENT, steps: 0 };
      const observed = (await observeClock(original.page, context, opener(body)))!;
      const [probe] = observed.observation.browser.probes;
      expect(probe).toMatchObject({ kind: "time-limit", stopped: "change", elapsedMs: 5 * MINUTE, changes: [{ kind: "field-cleared", name: "Notes" }] });
      expect(probe!.kind === "time-limit" && probe!.evidence.map((ref) => ref.ref)).toEqual(["run_clock/tree_diff/f1-s1-clock.json"]);
      expect(observed.observation.browser.evidence.map((ref) => ref.ref)).toEqual(["run_clock/tree_diff/f1-s1-after.json", "run_clock/tree_diff/f1-s1-clock.json"]);
      expect(observed.observation.context.stepId).toBe("s1");

      // The original runs on the real clock: its interval still ticks, Date is real, the field keeps its value.
      const read = () => original.page.evaluate(() => ({ now: Date.now(), count: Number(document.getElementById("count")!.textContent), value: (document.getElementById("notes") as HTMLInputElement).value }));
      const first = await read();
      await new Promise((resolve) => setTimeout(resolve, 300));
      const second = await read();
      expect(Math.abs(second.now - Date.now())).toBeLessThan(5_000);
      expect(second.count).toBeGreaterThan(first.count);
      expect(second.value).toBe("Typed by the test");
      expect(original.page.context().pages().length).toBe(pagesBefore);
    } finally {
      await original.close();
    }
  });

  it("closes the fresh context whatever happens", { timeout: 60_000 }, async () => {
    let closed = 0;
    const open = async (): Promise<FreshPage> => {
      const fresh = await openHtml(browser, "<p>Page</p>");
      return { page: fresh.page, close: async () => { closed += 1; await fresh.close(); } };
    };
    await advanceClock(open, { checkpointsMs: [MINUTE] });
    expect(closed).toBe(1);
    const failing = async (): Promise<FreshPage> => {
      const fresh = await open();
      await fresh.page.close();
      return fresh;
    };
    // A page closed under the probe: it throws, and still closes the context.
    await expect(advanceClock(failing, { checkpointsMs: [MINUTE] })).rejects.toThrow();
    expect(closed).toBe(2);
  });

  it("measures nothing when the page under test isn't the one the opener loads, and keeps nothing", { timeout: 60_000 }, async () => {
    const body = `<h1>Step</h1>${later(2 * MINUTE, 'location.href = "/timed-out";')}`;
    let closed = 0;
    const open = async (): Promise<FreshPage> => {
      const fresh = await openHtml(browser, body);
      return { page: fresh.page, close: async () => { closed += 1; await fresh.close(); } };
    };
    const original = await openHtml(browser, body);
    try {
      // The flow moved on to another page: the opener's page (the start page) isn't this one.
      await original.page.goto(`${ORIGIN}/next`);
      const evidence = new MemoryEvidenceStore("run_clock");
      const context: ObserveContext = { runId: "run_clock", flowId: "f1", scenario: "initial-state", evidence, environment: ENVIRONMENT, steps: 0 };
      expect(await observeClock(original.page, context, open)).toBeNull();
      expect(context.steps).toBe(0);
      expect(evidence.items.size).toBe(0);
      expect(closed).toBe(1);

      // Only the fragment differs: the same page, so it is measured.
      await original.page.goto(`${ORIGIN}/#top`);
      const observed = await observeClock(original.page, context, open);
      expect(observed?.observation.browser.probes).toEqual([expect.objectContaining({ kind: "time-limit", stopped: "change", elapsedMs: 5 * MINUTE })]);
      expect(closed).toBe(2);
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

describe("clock-advance over every fixture page", () => {
  // At least the 29 locked ones; no exact count, so a fixture added on main is checked, not a failure.
  it("finds the fixtures", () => expect(FIXTURE_IDS.length).toBeGreaterThanOrEqual(29));

  it("runs every page to 20 hours without a failure, and only the timer fixtures change", { timeout: 600_000 }, async () => {
    const outcomes: { id: string; error?: string; stopped?: string; changes?: string[] }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        try {
          const probe = await advanceClock(fixtureOpener(id));
          outcomes.push({ id, stopped: probe.stopped, changes: probe.changes.map((change) => change.kind) });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message });
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // Only the 2.2.1 timer fixtures (issue #180) have a timer on load: a redirect at 2 minutes, and
    // dialogs at 15, 15 and 3 minutes. Every other page runs to 20 hours with no change.
    const timers = { "fx-55": ["navigation"], "fx-56": ["dialog"], "fx-57": ["dialog"], "fx-58": ["dialog"] };
    expect(outcomes.filter((outcome) => outcome.stopped !== "limit")).toEqual(Object.entries(timers).map(([id, changes]) => ({ id, stopped: "change", changes })));
  });
});
