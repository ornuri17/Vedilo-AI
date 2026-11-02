import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { armSettle, captureTree, resolveTarget, targetRefFor, waitForSettle } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const PAGE = `
  <main>
    <input id="field" aria-label="Field">
    <div role="status" id="status"></div>
    <form id="slow" aria-label="Slow"><p>Slow form</p></form>
    <p id="plain">Plain</p>
  </main>
  <script>
    window.invalidate = () => document.getElementById("field").setAttribute("aria-invalid", "true");
    window.announce = () => (document.getElementById("status").textContent = "Saved");
    window.slow = (ms) => {
      const form = document.getElementById("slow");
      form.setAttribute("aria-busy", "true");
      document.getElementById("status").textContent = "Checking";
      setTimeout(() => { form.removeAttribute("aria-busy"); document.getElementById("status").textContent = "Done"; }, ms);
    };
    window.restyle = () => (document.getElementById("plain").style.color = "red");
  </script>`;

// The page's own functions stand in for what a step's action would trigger.
const trigger = (expression: string) => (page: import("playwright").Page) => page.evaluate(expression);

describe("settle", () => {
  it("settles on aria-invalid and on live-region text, quickly", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    await armSettle(page);
    await trigger("invalidate()")(page);
    const invalid = await waitForSettle(page);
    expect(invalid).toMatchObject({ signal: "aria-invalid", retried: false });
    expect(invalid.elapsedMs).toBeLessThan(1000);
    await armSettle(page);
    await trigger("announce()")(page);
    expect(await waitForSettle(page)).toMatchObject({ signal: "live-region", retried: false });
    await close();
  });

  it("waits while anything is aria-busy and settles on the retry when the work outlasts the first budget", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    await armSettle(page);
    await trigger("slow(900)")(page);
    const result = await waitForSettle(page, { budgetMs: 500, retryBudgetMs: 2000 });
    expect(result.retried).toBe(true);
    expect(["busy-cleared", "live-region"]).toContain(result.signal);
    expect(result.elapsedMs).toBeGreaterThanOrEqual(900);
    await close();
  });

  it("settles on a plain DOM change after a quiet period, and reports null when nothing happens", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    await armSettle(page);
    await trigger("restyle()")(page);
    expect((await waitForSettle(page)).signal).toBe("dom");
    await armSettle(page);
    const nothing = await waitForSettle(page, { budgetMs: 200, retryBudgetMs: 200 });
    expect(nothing).toMatchObject({ signal: null, retried: true, budgetMs: 400 });
    await close();
  });

  it("settles on a focus move", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    await armSettle(page);
    await page.keyboard.press("Tab");
    expect((await waitForSettle(page)).signal).toBe("focus");
    await close();
  });
});

describe("target resolution", () => {
  const TARGETS = `
    <main>
      <button>Continue</button><button>Continue</button>
      <button>Save</button><button disabled>Send</button>
      <div style="cursor:pointer" onclick="void 0">Next step</div>
      <button hidden>Hidden</button>
    </main>`;

  it("resolves exactly one visible, enabled match, and names every other outcome", async () => {
    const { page, close } = await openHtml(browser, TARGETS);
    const { snapshot } = await captureTree(page);
    expect(resolveTarget(snapshot, { role: "button", name: "save" })).toEqual({ ok: true, key: keyOf(snapshot, "button", "Save") });
    expect(resolveTarget(snapshot, { role: "button", name: "Continue" })).toMatchObject({ ok: false, reason: "ambiguous_target" });
    expect(resolveTarget(snapshot, { role: "button", name: "Send" })).toMatchObject({ ok: false, reason: "target_disabled" });
    expect(resolveTarget(snapshot, { role: "button", name: "Hidden" })).toMatchObject({ ok: false, reason: "target_not_found" });
    expect(resolveTarget(snapshot, { role: "button", name: "Missing" })).toMatchObject({ ok: false, reason: "target_not_found" });
    await close();
  });

  it("resolves an unnamed control by role and text, and builds that reference back", async () => {
    const { page, close } = await openHtml(browser, TARGETS);
    const { snapshot } = await captureTree(page);
    const key = keyOf(snapshot, "generic", "Next step");
    expect(targetRefFor(snapshot, key)).toEqual({ role: "generic", name: "", text: "Next step" });
    expect(resolveTarget(snapshot, { role: "generic", name: "", text: "next  STEP" })).toEqual({ ok: true, key });
    expect(resolveTarget(snapshot, { role: "generic", name: "", text: "Other" })).toMatchObject({ reason: "target_not_found" });
    await close();
  });
});
