// The dialog-focus probe on pages built in the test, one condition per page, and over every
// benchmark fixture page, read only: nothing in fixtures/ is edited.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { Environment } from "@vedilo/shared";
import { captureStep, captureTree, dialogFocusProbe, focusByKeyboard, MemoryEvidenceStore, observeDialog, observeDialogFocus, type DialogFocusProbe, type ObserveContext } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "dialog-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };

// A modal opened by a button. `into` focuses its close button on open, `back` returns focus to the
// opener on close, `escape` closes it on Escape, `modal` sets aria-modal.
const DIALOG = ({ into = true, back = true, escape = true, modal = true } = {}) => `
  <style>[hidden] { display: none !important; } .dialog { position: fixed; inset: 20% 30%; background: #fff; border: 1px solid #000; padding: 16px; }</style>
  <main>
    <p>You agree to the <button type="button" id="open">Terms of Service</button>.</p>
    <button type="button">Create account</button>
  </main>
  <div class="dialog" role="dialog" ${modal ? `aria-modal="true"` : ""} aria-labelledby="title" id="dialog" hidden>
    <h2 id="title">Terms of Service</h2><p>Keep your password private.</p><button type="button" id="close">Close</button>
  </div>
  <script>
    const open = document.getElementById("open"), dialog = document.getElementById("dialog"), closeButton = document.getElementById("close");
    const show = () => { dialog.hidden = false; ${into ? "closeButton.focus();" : ""} };
    const hide = () => { dialog.hidden = true; ${back ? "open.focus();" : "document.activeElement.blur();"} };
    open.addEventListener("click", show);
    closeButton.addEventListener("click", hide);
    document.addEventListener("keydown", (event) => { if (${escape} && event.key === "Escape" && !dialog.hidden) hide(); });
  </script>`;

const probeOn = async (body: string, opener = "Terms of Service") => {
  const { page: tab, close } = await openHtml(browser, body);
  const tree = await captureTree(tab);
  const openerKey = keyOf(tree.snapshot, "button", opener);
  const run = await dialogFocusProbe(tab, openerKey, { tree });
  await close();
  return { openerKey, run, probe: run?.probe };
};

describe("dialog-focus probe, one condition per page", () => {
  it("reports a correct modal clean: focus moves in, and back to the opener when Escape closes it", async () => {
    const { openerKey, run, probe } = await probeOn(DIALOG());
    expect(probe).toMatchObject({ openerKey, modal: true, focusInside: true, closedByEscape: true, focusAfterClose: openerKey, focusReturned: true });
    expect(run!.open.snapshot.nodes[probe!.focusAfterOpen]).toMatchObject({ role: "button", name: "Close" });
  });

  it("reports focus not moved into the modal", async () => {
    const { openerKey, probe } = await probeOn(DIALOG({ into: false }));
    expect(probe).toMatchObject({ focusInside: false, focusAfterOpen: openerKey });
  });

  it("reports focus not returned to the opener on close", async () => {
    const { openerKey, run, probe } = await probeOn(DIALOG({ back: false }));
    expect(probe).toMatchObject({ focusInside: true, closedByEscape: true, focusReturned: false });
    expect(probe!.focusAfterClose).not.toBe(openerKey);
    expect(probe!.focusAfterClose).toBe(run!.closed.snapshot.rootKey);
  });

  it("leaves the return untested when Escape doesn't close the modal", async () => {
    const { probe } = await probeOn(DIALOG({ escape: false }));
    expect(probe).toMatchObject({ focusInside: true, closedByEscape: false, focusReturned: null });
  });

  it("records a dialog that isn't modal as such", async () => {
    const { probe } = await probeOn(DIALOG({ modal: false }));
    expect(probe).toMatchObject({ modal: false, focusInside: true, focusReturned: true });
  });

  it("reads a native dialog opened with showModal as modal, and the browser's own focus return", async () => {
    const native = `<main><button type="button" id="open">Details</button></main>
      <dialog id="d"><p>More about the plan.</p><button type="button">OK</button></dialog>
      <script>document.getElementById("open").addEventListener("click", () => document.getElementById("d").showModal());</script>`;
    const { openerKey, probe } = await probeOn(native, "Details");
    expect(probe).toMatchObject({ modal: true, focusInside: true, closedByEscape: true, focusAfterClose: openerKey, focusReturned: true });
  });

  it("records nothing when the button opens no dialog", async () => {
    const { run } = await probeOn(`<main><button type="button" onclick="this.textContent = 'Pressed'">Terms of Service</button></main>`);
    expect(run).toBeNull();
  });
});

describe("dialog-focus probe as a step", () => {
  it("keeps the view as the probe found it, the dialog only in evidence, and returns the tree after Escape", async () => {
    const { page: tab, close } = await openHtml(browser, DIALOG());
    const context: ObserveContext = { runId: "run_step", flowId: "f", scenario: "open-dialog", evidence: new MemoryEvidenceStore("run_step"), environment: ENVIRONMENT, steps: 0 };
    const tree = await captureTree(tab);
    const observed = await observeDialogFocus(tab, context, keyOf(tree.snapshot, "button", "Terms of Service"), tree);
    expect(observed!.observation.context).toMatchObject({ stepId: "s1", action: { type: "keyboard", keys: ["Enter", "Escape"] }, target: { role: "button", name: "Terms of Service" } });
    expect(Object.values(observed!.observation.browser.after.nodes).some((node) => node.role === "dialog")).toBe(false);
    const [probe] = observed!.observation.browser.probes as DialogFocusProbe[];
    expect(probe!.evidence.map((ref) => ref.ref)).toEqual([expect.stringMatching(/f-s1-dialog-open\.json$/), expect.stringMatching(/f-s1-dialog-closed\.json$/)]);
    expect(Object.values(observed!.tree.snapshot.nodes).some((node) => node.role === "dialog")).toBe(false);
    // No dialog opened: no step id is taken.
    const none = await observeDialogFocus(tab, context, keyOf(tree.snapshot, "button", "Create account"));
    expect(none).toBeNull();
    expect(context.steps).toBe(1);
    await close();
  });
});

const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
const FIXTURE_IDS = fixturePageIds();
const FIXTURE_ORIGIN = "http://fixtures.test";

async function openFixture(id: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "UTC" });
  const tab = await context.newPage();
  const html = readFileSync(join(FIXTURES, id, "index.html"));
  await tab.route(`${FIXTURE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
  await tab.goto(`${FIXTURE_ORIGIN}/${id}/index.html`);
  return { page: tab, close: () => context.close() };
}

describe(`dialog-focus probe over the ${FIXTURE_IDS.length} fixture pages`, () => {
  it("reads every locked page", () => expect(FIXTURE_IDS).toEqual(expect.arrayContaining(lockedPageIds())));

  it("opens each page's dialog from its opener without a failure", { timeout: 300_000 }, async () => {
    const outcomes: { id: string; error?: string; skipped?: true; probe?: Partial<DialogFocusProbe> | null }[] = [];
    const queue = [...FIXTURE_IDS];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const { page: tab, close } = await openFixture(id);
        const context: ObserveContext = { runId: `run_${id}`, flowId: "f", scenario: "open-dialog", evidence: new MemoryEvidenceStore(`run_${id}`), environment: { ...ENVIRONMENT, viewport: { width: 1280, height: 800 } }, steps: 0 };
        try {
          // A sign-up fixture's terms dialog opens from the button with id open-terms; on a two-step
          // sign-up it is only on a later step, which this test doesn't fill its way to. The
          // account settings fixtures (fx-36 to fx-43) open theirs from open-export.
          const tree = await captureTree(tab);
          const opener = tree.snapshot.order.find((key) => ["open-terms", "open-export"].includes(tree.snapshot.nodes[key]!.dom?.attributes.id ?? ""));
          if (!opener) {
            outcomes.push({ id, skipped: true });
            continue;
          }
          const observed = await observeDialogFocus(tab, context, opener, tree);
          const probe = observed?.observation.browser.probes[0] as DialogFocusProbe | undefined;
          outcomes.push({ id, probe: probe ? { modal: probe.modal, focusInside: probe.focusInside, closedByEscape: probe.closedByEscape, focusReturned: probe.focusReturned } : null });
        } catch (error) {
          outcomes.push({ id, error: (error as Error).message });
        } finally {
          await close();
        }
      }
    }));
    outcomes.sort((a, b) => a.id.localeCompare(b.id));
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    // Every page's dialog opened and was recorded; what each shows is for the rule's own card to compare with expected.json.
    expect(outcomes.filter((outcome) => outcome.skipped).map((outcome) => outcome.id)).toEqual(["fx-20", "fx-23", "fx-25", "fx-26"]);
    const probed = outcomes.filter((outcome) => !outcome.skipped);
    // Each opened a modal and moved focus into it, except fx-37's (its 2.4.3 defect). Escape closes
    // every one and returns focus to the opener, except fx-07's, which traps focus (its 2.1.2
    // defect), so the return is untested, and fx-38's, which drops focus (its 2.4.3 defect).
    expect(probed.filter((outcome) => !outcome.probe?.modal || !outcome.probe.focusInside).map((outcome) => outcome.id)).toEqual(["fx-37"]);
    expect(probed.filter((outcome) => outcome.probe?.focusReturned !== true).map((outcome) => [outcome.id, outcome.probe])).toEqual([
      ["fx-07", { modal: true, focusInside: true, closedByEscape: false, focusReturned: null }],
      ["fx-38", { modal: true, focusInside: true, closedByEscape: true, focusReturned: false }],
    ]);
  });
});

// A button that submits its form and loads a new page, as Apply, Search or Subscribe buttons do
// (review of PR 302): the key press's navigation comes while the step waits for its signal or reads
// the tree. The step waits for the new document, and the dialog probes find no dialog there, never
// an error from the old document going mid-read. The server answers after 0 ms to 2 s.
describe("a button whose Enter submits its form and loads a new page", () => {
  const APPLY = `<main><form action="/" method="get"><label>Plan <select name="plan"><option>Starter</option><option>Team</option></select></label> <button type="submit">Apply plan</button></form><button type="button">Create account</button></main>`;
  const openDelayed = async (delayMs: number) => {
    const opened = await openHtml(browser, APPLY);
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${APPLY}<p>Plan applied.</p></body></html>`;
    await opened.page.route(/\?plan=/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      await route.fulfill({ status: 200, contentType: "text/html", body: html });
    });
    return opened;
  };
  const DELAYS = [0, 50, 200, 800, 2000];

  it("reads the new document once it has loaded, with the signal navigation", { timeout: 120_000 }, async () => {
    for (const delayMs of DELAYS) {
      const { page: tab, close } = await openDelayed(delayMs);
      try {
        const tree = await captureTree(tab);
        const attempt = await focusByKeyboard(tab, keyOf(tree.snapshot, "button", "Apply plan"), tree);
        expect(attempt.reached).toBe(true);
        const step = await captureStep(tab, () => tab.keyboard.press("Enter"), { before: attempt.tree });
        expect(step.settle.signal, `${delayMs} ms`).toBe("navigation");
        expect(Object.values(step.after.snapshot.nodes).some((node) => node.text === "Plan applied." || node.name === "Plan applied."), `${delayMs} ms`).toBe(true);
      } finally {
        await close();
      }
    }
  });

  it("is no dialog for the dialog-focus probe and the open-dialog step, whatever the delay", { timeout: 180_000 }, async () => {
    for (const delayMs of DELAYS) {
      for (const probe of ["dialog-focus", "open-dialog"] as const) {
        const { page: tab, close } = await openDelayed(delayMs);
        try {
          const tree = await captureTree(tab);
          const opener = keyOf(tree.snapshot, "button", "Apply plan");
          const context: ObserveContext = { runId: "run_dialog_test", flowId: "f-dialog", scenario: probe, evidence: new MemoryEvidenceStore("run_dialog_test"), environment: ENVIRONMENT, steps: 0 };
          const run = probe === "dialog-focus" ? await dialogFocusProbe(tab, opener, { tree }) : await observeDialog(tab, context, opener, tree);
          expect(run, `${probe}, ${delayMs} ms`).toBeNull();
        } finally {
          await close();
        }
      }
    }
  });
});
