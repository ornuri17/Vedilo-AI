// audit(page) on inline pages: it sends no input and leaves nothing behind, reports what it didn't
// run as not_tested, and turns a page it can't capture into a result instead of a throw. The pages
// are written for these tests, not copied from fixtures.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryEvidenceStore, type EvidenceStore } from "@vedilo/capture";
import { chromium, type Browser, type Frame, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, createSession, knowledge, NOTHING_TO_AUDIT } from "../src/index.ts";

const ORIGIN = "https://audit.test";
const VIEWPORT = { width: 1000, height: 700 };

let browser: Browser;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "vedilo-audit-"));
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

// Each case writes its own report folder under a temporary root.
const at = (name: string) => ({ name, dir: root });

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

async function openPage(body: string | Record<string, string>, initScript?: string): Promise<Page> {
  const pages = typeof body === "string" ? { "/": body } : body;
  const context = await browser.newContext({ viewport: VIEWPORT });
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    const html = pages[new URL(route.request().url()).pathname];
    return html === undefined ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ status: 200, contentType: "text/html", body: wrap(html) });
  });
  await page.goto(`${ORIGIN}/`);
  return page;
}

/** Resolves when the main frame of `page` next navigates; it listens from the moment of the call. */
function mainFrameNavigated(page: Page): Promise<void> {
  return new Promise((resolve) => {
    const onNavigation = (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      page.off("framenavigated", onNavigation);
      resolve();
    };
    page.on("framenavigated", onNavigation);
  });
}

/**
 * `inner`, except that capture's first write of evidence starts a navigation of `page` to `url` and
 * waits until the main frame has navigated. Capture reads the tree before it writes, with no
 * navigation pending, and can't end before the navigation commits: it commits inside capture,
 * whatever the timing. `navigation()` is that page.goto.
 */
function navigateOnFirstWrite(page: Page, url: string, inner: EvidenceStore): { evidence: EvidenceStore; navigation: () => Promise<unknown> } {
  let goto: Promise<unknown> | undefined;
  let committed: Promise<void> | undefined;
  const held = () => {
    if (!committed) {
      committed = mainFrameNavigated(page);
      goto = page.goto(url);
    }
    return committed;
  };
  const evidence: EvidenceStore = {
    put: (kind, name, content) => held().then(() => inner.put(kind, name, content)),
    putJson: (kind, name, value) => held().then(() => inner.putJson(kind, name, value)),
    putSnapshot: (name, snapshot) => held().then(() => inner.putSnapshot(name, snapshot)),
  };
  return { evidence, navigation: () => goto ?? Promise.reject(new Error("capture wrote no evidence, so the page never navigated")) };
}

const FORM = `
  <main>
    <h1>Create your account</h1>
    <form>
      <label for="name">Full name</label><input id="name" autocomplete="name">
      <input id="email" type="email" placeholder="">
      <div id="terms" style="cursor: pointer">Accept the terms</div>
      <button>Create account</button>
    </form>
  </main>
  <script>document.getElementById("terms").addEventListener("click", () => document.body.append("accepted"));</script>`;

describe("what audit reports", () => {
  it("judges the view: a field with no label is a confirmed finding with evidence", async () => {
    const page = await openPage(FORM);
    const result = await audit(page, at("case-2"));
    await page.context().close();
    expect(result.state).toBe("failures_found");
    const unlabeled = result.confirmed.find((finding) => finding.rule.id === "rule.forms.label-present");
    expect(unlabeled?.element?.treePath).toContain("textbox");
    expect(unlabeled?.evidence.length).toBeGreaterThan(0);
    expect(unlabeled?.flowId).toBe("audit-1");
    expect(result.standingLine).toBe("Chrome accessibility-tree analysis, not verified with NVDA");
  });

  it("reports nothing it didn't run as passed: those rules are not_tested with a reason", async () => {
    const { rules } = knowledge();
    const page = await openPage(FORM);
    const result = await audit(page, at("case-3"));
    await page.context().close();
    const run = new Set([
      "rule.forms.label-present", "rule.controls.accessible-name", "rule.forms.input-purpose", "rule.reading.meaningful-sequence", "rule.forms.instructions-reachable", "rule.tables.structure",
      // The media rules (#179) need only the view; on a page with no media they give no result.
      "rule.media.alternative-present", "rule.media.captions-present", "rule.media.description-or-alternative", "rule.media.audio-description", "rule.media.live-captions",
      // The meta refresh rule (#180) needs only the view too; on a page with none it gives no result.
      "rule.timing.meta-refresh",
      // The page and control rules (#201) read the view's facts, which audit adds to every view.
      "rule.page.title", "rule.page.language", "rule.media.audio-control", "rule.page.bypass-blocks", "rule.controls.label-in-name",
      // So do the contrast and target size rules (#202).
      "rule.contrast.text-minimum", "rule.contrast.non-text", "rule.targets.minimum-size",
    ]);
    // Only rules that ran have an outcome other than not_tested.
    for (const entry of result.coverage) {
      if (entry.outcome !== "not_tested") expect(run.has(entry.ruleId), `${entry.ruleId} has outcome ${entry.outcome}`).toBe(true);
    }
    // Every other rule is listed, with a reason, and each of its criteria is a not_tested coverage entry.
    const notTested = new Map(result.notTested.map((entry) => [entry.ruleId, entry]));
    for (const ruleId of rules.ids().filter((id) => !run.has(id))) {
      const entry = notTested.get(ruleId);
      expect(entry, `${ruleId} isn't listed as not tested`).toBeDefined();
      expect(entry!.reason.trim()).not.toBe("");
      for (const wcag of entry!.criteria) {
        expect(result.coverage).toContainEqual({ wcag, ruleId, scenario: "initial-state", outcome: "not_tested", findingIds: [], reason: entry!.reason });
      }
    }
    for (const ruleId of run) expect(notTested.has(ruleId)).toBe(false);
    // The element presented as a control is never clicked, so role-exposed isn't judged.
    expect(notTested.get("rule.controls.role-exposed")?.reason).toMatch(/^needs a pointer click/);
    expect(result.findings.some((finding) => finding.rule.id === "rule.controls.role-exposed")).toBe(false);
    expect(notTested.has("rule.forms.error-described-in-text")).toBe(true);
    expect(notTested.get("rule.labels.descriptive")?.reason).toMatch(/model/);
  });

  it("gives each call its own flow and doesn't fold findings across calls", async () => {
    const page = await openPage(FORM);
    const session = createSession({ runId: "run_two_calls" });
    const first = await audit(page, { session });
    const second = await audit(page, { session });
    await page.context().close();
    expect([first.flow.flowId, second.flow.flowId]).toEqual(["audit-1", "audit-2"]);
    expect(first.runId).toBe("run_two_calls");
    expect(second.runId).toBe("run_two_calls");
    expect(session.calls).toBe(2);
    // The second call judges its own view again rather than treating the fields as already seen.
    expect(second.findings.map((finding) => finding.rule.id)).toEqual(first.findings.map((finding) => finding.rule.id));
    expect(second.findings.every((finding) => finding.flowId === "audit-2")).toBe(true);
  });

  it("says a clean result is not a pass", async () => {
    const page = await openPage(`<main><h1>Sign in</h1><form><label for="e">Email</label><input id="e" type="email" autocomplete="email"><button>Continue</button></form></main>`);
    const result = await audit(page, at("case-4"));
    await page.context().close();
    expect(result.state).toBe("no_failures");
    expect(result.message).toMatch(
      /^No failures found\. This is not a pass: \d+ checks were inconclusive; of the 55 criteria, \d+ (is|are) settled by Vedilo, .*\d+ (is|are) not built yet(?: and \d+ (was|were) not tested in this run)?\.$/,
    );
    // The ledger counts every criterion of the list once, and none of its statuses is a pass.
    const { total, counts } = result.ledger;
    expect(total).toBe(55);
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBe(55);
    expect(Object.keys(counts)).not.toContain("pass");
    // 2.3.1 has its rule now (#173), so it no longer needs a person; audit never records the view,
    // so here it is among those not tested in this run.
    // 1.2.1 to 1.2.5 have their rules now (#179); this page has no media, so they are not tested either.
    // So has 2.2.1 (#180): this page has no meta refresh, and audit never runs the clock probe.
    // And 3.3.4 (#181), whose consequence tags only a planned run reads: no criterion is left to a person.
    // 1.4.10 and 1.3.4 have their rules now (#187), which audit never runs: two fewer not built yet.
    expect(counts["needs a person"]).toBe(0);
    // 1.4.4 and 1.4.12 have their rules now (#188), which audit never runs either: two fewer again.
    // 2.4.2, 3.1.1, 1.4.2, 2.5.3 and 2.4.1 have their rules now (#201), read from the view: five fewer.
    // 1.4.3, 1.4.11 and 2.5.8 have their rules now (#202), read from the view: three fewer.
    // 3.2.1 and 3.2.2 have their rules now (#203), which need the opt-in keyboard and inputs probes: two fewer.
    expect(counts["not built yet"]).toBe(16);
  });
});

describe("audit sends no input and leaves nothing on the page", () => {
  // Records every event of these kinds, trusted or not, in the capture phase on window.
  const RECORDED = ["click", "dblclick", "mousedown", "mouseup", "mousemove", "pointerdown", "pointerup", "keydown", "keyup", "keypress", "beforeinput", "input", "change", "focus", "blur", "focusin", "focusout", "scroll", "wheel", "paste", "copy"];
  const RECORDER = `
    window.__events = [];
    for (const type of ${JSON.stringify(RECORDED)}) window.addEventListener(type, (event) => window.__events.push(type + (event.isTrusted ? "" : " (untrusted)")), true);`;

  it("records no click, key, input, focus, blur or scroll event during audit", async () => {
    const page = await openPage(`${FORM}<div style="height: 3000px">tall content</div><script>${RECORDER}</script>`);
    await page.locator("#name").focus();
    // Scroll events fire on the next frame, so wait for this one before clearing the record.
    await page.evaluate(() => new Promise((resolve) => {
      window.addEventListener("scroll", resolve, { once: true });
      window.scrollTo(0, 200);
    }));
    await page.evaluate(() => ((window as unknown as { __events: string[] }).__events = []));
    const result = await audit(page, at("case-5"));
    const events = await page.evaluate(() => (window as unknown as { __events: string[] }).__events);
    const where = await page.evaluate(() => ({ focused: document.activeElement?.id, scrollY: window.scrollY }));
    // The recorder works: a real key press after the audit is recorded.
    await page.keyboard.press("a");
    const after = await page.evaluate(() => (window as unknown as { __events: string[] }).__events);
    await page.context().close();
    expect(result.state).toBe("failures_found");
    expect(events).toEqual([]);
    expect(where).toEqual({ focused: "name", scrollY: 200 });
    expect(after).toContain("keydown");
  });

  it("adds no event listener or observer to the page, and no listener to the Playwright page", async () => {
    // Counts listeners and observers that are active, wrapping the page's own APIs before any script runs.
    const COUNTER = `
      (() => {
        const ids = new WeakMap();
        let next = 0;
        const idOf = (value) => (ids.has(value) || ids.set(value, ++next), ids.get(value));
        const keyOf = (target, type, listener, options) => [idOf(target), type, idOf(listener), typeof options === "boolean" ? options : Boolean(options && options.capture)].join("|");
        const listeners = new Set();
        let observers = 0;
        window.__active = () => ({ listeners: listeners.size, observers });
        const add = EventTarget.prototype.addEventListener;
        const remove = EventTarget.prototype.removeEventListener;
        EventTarget.prototype.addEventListener = function (type, listener, options) {
          if (listener) listeners.add(keyOf(this, type, listener, options));
          return add.call(this, type, listener, options);
        };
        EventTarget.prototype.removeEventListener = function (type, listener, options) {
          if (listener) listeners.delete(keyOf(this, type, listener, options));
          return remove.call(this, type, listener, options);
        };
        for (const name of ["MutationObserver", "ResizeObserver", "IntersectionObserver", "PerformanceObserver"]) {
          const Original = window[name];
          if (!Original) continue;
          window[name] = class extends Original {
            #observing = false;
            observe(...args) { if (!this.#observing) observers += 1; this.#observing = true; return super.observe(...args); }
            disconnect() { if (this.#observing) observers -= 1; this.#observing = false; return super.disconnect(); }
          };
        }
      })();`;
    const page = await openPage(`${FORM}<script>new MutationObserver(() => {}).observe(document.body, { childList: true });</script>`, COUNTER);
    const active = () => page.evaluate(() => (window as unknown as { __active(): { listeners: number; observers: number } }).__active());
    const before = await active();
    const playwrightBefore = (page as unknown as NodeJS.EventEmitter).listenerCount("framenavigated");
    const result = await audit(page, at("case-6"));
    const after = await active();
    expect(result.state).toBe("failures_found");
    // The counter works: the page's own listener and observer are counted.
    expect(before.listeners).toBeGreaterThan(0);
    expect(before.observers).toBe(1);
    expect(after).toEqual(before);
    expect((page as unknown as NodeJS.EventEmitter).listenerCount("framenavigated")).toBe(playwrightBefore);
    await page.context().close();
  });
});

describe("pages audit can't judge", () => {
  it("a blank page returns no_results with the message, and doesn't throw", async () => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    const blank = await audit(page, at("case-7"));
    await context.close();
    expect(blank.state).toBe("no_results");
    expect(blank.message).toBe(NOTHING_TO_AUDIT);
    expect(blank.message).toBe("Nothing to audit: the page has no content yet. Wait for the page before calling audit.");
    expect(blank.findings).toEqual([]);
    expect(blank.testFailures).toEqual([]);
    expect(blank.coverage.every((entry) => entry.outcome === "not_tested")).toBe(true);

    const empty = await openPage(`<div>   </div>`);
    const result = await audit(empty, at("case-8"));
    await empty.context().close();
    expect(result.state).toBe("no_results");
  });

  it("a closed page returns an environment_error test failure, never a finding", async () => {
    const page = await openPage(FORM);
    await page.context().close();
    const result = await audit(page, at("case-9"));
    expect(result.state).toBe("test_failure");
    expect(result.findings).toEqual([]);
    expect(result.testFailures).toHaveLength(1);
    expect(result.testFailures[0]).toMatchObject({ reason: "environment_error", flowId: "audit-1", stepId: "s1" });
    expect(result.testFailures[0]!.detail).toMatch(/closed/);
    expect(result.message).toMatch(/^The audit couldn't run: the page was closed/);
    expect(result.coverage.every((entry) => entry.outcome === "not_tested")).toBe(true);
  });

  it("a page that navigates during capture returns an environment_error test failure", async () => {
    const page = await openPage({ "/": "<main><h1>First page</h1></main>", "/next": "<main><h1>Next page</h1></main>" });
    const { evidence, navigation } = navigateOnFirstWrite(page, `${ORIGIN}/next`, new MemoryEvidenceStore("case-10"));
    const result = await audit(page, { session: createSession({ evidence }) });
    await navigation();
    await page.context().close();
    expect(result.state).toBe("test_failure");
    expect(result.testFailures[0]).toMatchObject({ reason: "environment_error" });
    expect(result.testFailures[0]!.detail).toMatch(/navigated while it was being captured/);
    expect(result.findings).toEqual([]);
  });

  it("a page in another browser returns an environment_error test failure that names CDP", async () => {
    for (const engine of ["firefox", "webkit"]) {
      const page = { isClosed: () => false, context: () => ({ browser: () => ({ browserType: () => ({ name: () => engine }) }) }) } as unknown as Page;
      const result = await audit(page, { session: createSession() });
      expect(result.state).toBe("test_failure");
      expect(result.testFailures[0]).toMatchObject({ reason: "environment_error" });
      expect(result.testFailures[0]!.detail).toContain(engine);
      expect(result.testFailures[0]!.detail).toMatch(/Chrome DevTools Protocol \(CDP\)/);
      expect(result.testFailures[0]!.detail).toMatch(/Firefox and WebKit don't work/);
    }
  });
});
