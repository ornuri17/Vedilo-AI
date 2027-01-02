// audit(page, { probes }) on inline pages: the keyboard and paste probes judge what they reach and
// put the page back (focus, scroll, field values), the paste probe never touches a field with a
// value, and screenshots stay out of the report folder unless asked for. The pages are written for
// these tests, not copied from fixtures.

import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, PROBE_REASONS, type AuditResult } from "../src/index.ts";

const ORIGIN = "https://probes.test";
const VIEWPORT = { width: 1000, height: 700 };
const SECRET = "Hunter2-S3cret-qx7";

let browser: Browser;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "vedilo-probes-"));
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

const at = (name: string) => ({ name, dir: root });
const folderOf = (result: AuditResult) => join(result.reportPath!, "..");

async function openPage(body: string): Promise<Page> {
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Probe page</title></head><body>${body}</body></html>` }),
  );
  await page.goto(`${ORIGIN}/`);
  return page;
}

// Every paste event, by the id of the field it reached.
const PASTE_RECORDER = `window.__pastes = []; document.addEventListener("paste", (event) => window.__pastes.push(event.target.id), true);`;

const FORM = `
  <header style="position: sticky; top: 0; background: white"><a href="#main">Skip to the form</a></header>
  <main id="main">
    <h1>Create your account</h1>
    <form onsubmit="event.preventDefault()">
      <label for="name">Full name</label><input id="name" autocomplete="name">
      <label for="email">Email</label><input id="email" type="email" autocomplete="email" aria-describedby="email-error">
      <p id="email-error"></p>
      <label for="password">Password</label><input id="password" type="password" autocomplete="new-password">
      <label for="code">One-time code</label><input id="code" autocomplete="one-time-code" inputmode="numeric">
      <button type="submit">Create account</button>
    </form>
  </main>
  <div style="height: 2400px">More content</div>
  <script>
    // An onblur validator: leaving the email field empty shows an error.
    document.getElementById("email").addEventListener("blur", (event) => {
      const empty = event.target.value === "";
      event.target.setAttribute("aria-invalid", String(empty));
      document.getElementById("email-error").textContent = empty ? "Enter your email address" : "";
    });
    ${PASTE_RECORDER}
  </script>`;

/** Fills the form the way a team's test would, focuses a field and scrolls, then returns where things are. */
async function prepareForm(page: Page, { password = SECRET, code = "" } = {}) {
  await page.locator("#name").fill("Ada Lovelace");
  if (password) await page.locator("#password").fill(password);
  if (code) await page.locator("#code").fill(code);
  await page.locator("#name").focus();
  await page.evaluate(() => new Promise((resolve) => {
    window.addEventListener("scroll", resolve, { once: true });
    window.scrollTo(0, 120);
  }));
  return pageState(page);
}

const pageState = (page: Page) =>
  page.evaluate(() => ({
    focused: document.activeElement === document.body ? "body" : document.activeElement?.id,
    scroll: [window.scrollX, window.scrollY],
    values: Object.fromEntries(Array.from(document.querySelectorAll("input")).map((input) => [input.id, input.value])),
    dialogOpen: (document.querySelector("dialog") as HTMLDialogElement | null)?.open ?? null,
  }));

const pastes = (page: Page) => page.evaluate(() => (window as unknown as { __pastes: string[] }).__pastes);

/** Every file under `dir`, as relative paths. */
function filesIn(dir: string, prefix = ""): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? filesIn(path, `${prefix}${entry}/`) : [`${prefix}${entry}`];
  });
}

const ruleOutcomes = (result: AuditResult, ruleId: string) => result.coverage.filter((entry) => entry.ruleId === ruleId).map((entry) => entry.outcome);
const reasonOf = (result: AuditResult, ruleId: string) => result.notTested.find((entry) => entry.ruleId === ruleId)?.reason;

describe("the keyboard probe", () => {
  it("judges focus order, focus visible and obscured focus, and puts focus, scroll and values back", async () => {
    const page = await openPage(FORM);
    const before = await prepareForm(page);
    const result = await audit(page, { ...at("keyboard-form"), probes: ["keyboard"] });
    const after = await pageState(page);
    await page.context().close();

    expect(after).toEqual(before);
    expect(result.probes).toEqual({ ran: ["keyboard"], focusRestored: true, scrollRestored: true, fieldsRestored: true });
    expect(result.message).not.toMatch(/couldn't put back/);
    for (const ruleId of ["rule.focus.order", "rule.focus.visible", "rule.focus.not-obscured"]) {
      expect(ruleOutcomes(result, ruleId).filter((outcome) => outcome !== "not_tested"), ruleId).not.toEqual([]);
      expect(reasonOf(result, ruleId), ruleId).toBeUndefined();
    }
    // No dialog was open, so the trap probe had nothing to run on.
    expect(reasonOf(result, "rule.keyboard.no-trap")).toBe(PROBE_REASONS.noOpenDialog);
    // 2.1.1 needs a target reached with Tab and activated, which no probe does.
    expect(reasonOf(result, "rule.keyboard.operable")).toMatch(/^needs the target reached with Tab/);
    // The paste probe wasn't asked for.
    expect(reasonOf(result, "rule.auth.paste-allowed")).toMatch(/^needs the opt-in paste probe/);
  });

  it("puts focus back on the document when nothing had focus", async () => {
    const page = await openPage(FORM);
    await page.locator("#name").fill("Ada Lovelace");
    await page.locator("#name").blur();
    const before = await pageState(page);
    expect(before.focused).toBe("body");
    const result = await audit(page, { ...at("keyboard-body"), probes: ["keyboard"] });
    const after = await pageState(page);
    await page.context().close();
    expect(after).toEqual(before);
    expect(result.probes?.focusRestored).toBe(true);
  });

  it("runs the trap probe on a modal dialog that is already open, and leaves it open", async () => {
    const page = await openPage(`
      <main><h1>Plans</h1><label for="name">Full name</label><input id="name"><button>Compare plans</button></main>
      <dialog id="terms" aria-labelledby="terms-title">
        <h2 id="terms-title">Terms</h2>
        <label for="agree-name">Name</label><input id="agree-name" aria-describedby="agree-error"><p id="agree-error"></p>
        <label for="agree-code">One-time code</label><input id="agree-code" autocomplete="one-time-code">
        <button id="accept">Accept</button><button id="decline">Decline</button>
      </dialog>
      <div style="height: 2400px">More content</div>
      <script>
        document.getElementById("terms").showModal();
        // An onblur validator inside the dialog.
        document.getElementById("agree-name").addEventListener("blur", (event) => {
          document.getElementById("agree-error").textContent = event.target.value.length < 5 ? "Enter your full name" : "";
        });
        ${PASTE_RECORDER}
      </script>`);
    await page.locator("#agree-name").fill("Ada");
    await page.locator("#accept").focus();
    const before = await pageState(page);
    expect(before).toMatchObject({ focused: "accept", dialogOpen: true });
    const result = await audit(page, { ...at("keyboard-dialog"), probes: ["keyboard", "paste"] });
    const after = await pageState(page);
    const reached = await pastes(page);
    await page.context().close();

    expect(after).toEqual(before);
    expect(result.probes).toEqual({ ran: ["keyboard", "paste"], focusRestored: true, scrollRestored: true, fieldsRestored: true });
    expect(ruleOutcomes(result, "rule.keyboard.no-trap")).toEqual(["pass"]);
    expect(reached).toEqual(["agree-code"]);
    expect(ruleOutcomes(result, "rule.auth.paste-allowed")).toEqual(["pass"]);
    expect(reasonOf(result, "rule.keyboard.no-trap")).toBeUndefined();
  });

  it("says so when it can't put focus back: Escape closed the dialog that had focus", async () => {
    // A scripted modal that keeps Tab inside and closes on Escape, removing the focused button.
    const page = await openPage(`
      <main><h1>Account</h1><button>Open settings</button></main>
      <div id="modal" role="dialog" aria-modal="true" aria-label="Settings">
        <button id="first">Save</button><button id="last">Cancel</button>
      </div>
      <script>
        const modal = document.getElementById("modal");
        modal.addEventListener("keydown", (event) => {
          const buttons = [...modal.querySelectorAll("button")];
          if (event.key === "Escape") modal.remove();
          if (event.key !== "Tab") return;
          event.preventDefault();
          const index = buttons.indexOf(document.activeElement);
          buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
        });
      </script>`);
    await page.locator("#first").focus();
    const result = await audit(page, { ...at("keyboard-closed"), probes: ["keyboard"] });
    await page.context().close();

    expect(ruleOutcomes(result, "rule.keyboard.no-trap")).toEqual(["pass"]);
    expect(result.probes?.focusRestored).toBe(false);
    expect(result.message).toMatch(/The probes couldn't put back focus\.$/);
  });
});

describe("the paste probe", () => {
  it("pastes only into empty password and one-time-code fields, and empties them again", async () => {
    const page = await openPage(FORM);
    const before = await prepareForm(page, { password: "" });
    const result = await audit(page, { ...at("paste-empty"), probes: ["paste"] });
    const after = await pageState(page);
    const reached = await pastes(page);
    await page.context().close();

    expect(after).toEqual(before);
    expect(result.probes).toEqual({ ran: ["paste"], focusRestored: true, scrollRestored: true, fieldsRestored: true });
    expect(reached.sort()).toEqual(["code", "password"]);
    expect(ruleOutcomes(result, "rule.auth.paste-allowed")).toEqual(["pass"]);
    expect(reasonOf(result, "rule.auth.paste-allowed")).toBeUndefined();
    // The keyboard probe wasn't asked for.
    expect(reasonOf(result, "rule.focus.visible")).toMatch(/^needs the opt-in keyboard probe/);
  });

  it("never runs on a field that has a value, and says why", async () => {
    const page = await openPage(FORM);
    const before = await prepareForm(page, { password: SECRET, code: "123456" });
    const result = await audit(page, { ...at("paste-filled"), probes: ["paste"] });
    const after = await pageState(page);
    const reached = await pastes(page);
    await page.context().close();

    expect(after).toEqual(before);
    expect(after.values.password).toBe(SECRET);
    expect(reached).toEqual([]);
    expect(ruleOutcomes(result, "rule.auth.paste-allowed")).toEqual(["not_tested"]);
    expect(reasonOf(result, "rule.auth.paste-allowed")).toBe(PROBE_REASONS.fieldHasValue);
  });

  it("probes the empty field and still reports the one with a value as not tested", async () => {
    const page = await openPage(FORM);
    await prepareForm(page, { password: SECRET });
    const result = await audit(page, { ...at("paste-mixed"), probes: ["paste"] });
    const reached = await pastes(page);
    const values = (await pageState(page)).values;
    await page.context().close();

    expect(reached).toEqual(["code"]);
    expect(values).toMatchObject({ password: SECRET, code: "" });
    expect(ruleOutcomes(result, "rule.auth.paste-allowed").sort()).toEqual(["not_tested", "pass"]);
    expect(reasonOf(result, "rule.auth.paste-allowed")).toBe(PROBE_REASONS.fieldHasValue);
  });
});

describe("the paste probe on a field Tab can't reach", () => {
  // Both fields accept paste. The probe can't focus them, so it pastes nothing, and that must never
  // read as a field that refused the paste.
  const UNREACHABLE = {
    "a field taken out of the tab order": `
      <main><label for="password">Password</label><input id="password" type="password" tabindex="-1"></main>
      <script>${PASTE_RECORDER}</script>`,
    "a field behind a scripted modal that keeps Tab inside": `
      <main><label for="password">Password</label><input id="password" type="password"></main>
      <div role="dialog" aria-modal="true" aria-label="Cookies" id="cookies">
        <p>We use cookies.</p><button id="accept">Accept</button><button id="reject">Reject</button>
      </div>
      <script>
        const buttons = [document.getElementById("accept"), document.getElementById("reject")];
        document.addEventListener("keydown", (event) => {
          if (event.key !== "Tab") return;
          event.preventDefault();
          const next = (buttons.indexOf(document.activeElement) + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
          buttons[next].focus();
        });
        buttons[0].focus();
        ${PASTE_RECORDER}
      </script>`,
  };

  for (const [label, body] of Object.entries(UNREACHABLE)) {
    it(`is inconclusive, never a failure, for ${label}`, async () => {
      const page = await openPage(body);
      const result = await audit(page, { ...at(`paste-unreached-${label.split(" ").at(-1)}`), probes: ["paste"] });
      const reached = await pastes(page);
      await page.context().close();

      expect(reached).toEqual([]);
      expect(ruleOutcomes(result, "rule.auth.paste-allowed")).toEqual(["inconclusive"]);
      expect(result.findings.filter((finding) => finding.rule.id === "rule.auth.paste-allowed").map((finding) => finding.verdict)).toEqual(["inconclusive"]);
    });
  }
});

describe("what the probes leave in the report folder", () => {
  it("keeps no screenshot, and no typed secret anywhere, with both probes on", async () => {
    const page = await openPage(FORM);
    await prepareForm(page);
    const result = await audit(page, { ...at("folder-default"), probes: ["keyboard", "paste"] });
    await page.context().close();

    const folder = folderOf(result);
    const files = filesIn(folder);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => file.endsWith(".png") || file.includes("/screenshot/"))).toEqual([]);
    for (const file of files) expect(readFileSync(join(folder, file)).includes(SECRET), file).toBe(false);
    // Findings still cite evidence that exists: the snapshots.
    for (const finding of result.findings) {
      expect(finding.evidence.length).toBeGreaterThan(0);
      for (const ref of finding.evidence) expect(ref.kind).not.toBe("screenshot");
    }
  });

  it("keeps the focus screenshots with screenshots: true", async () => {
    const page = await openPage(FORM);
    await prepareForm(page);
    const result = await audit(page, { ...at("folder-screenshots"), probes: ["keyboard"], screenshots: true });
    await page.context().close();
    expect(filesIn(folderOf(result)).filter((file) => file.endsWith(".png")).length).toBeGreaterThan(0);
  });
});

describe("the hover probe", () => {
  const TOOLTIP = FORM.replace("<h1>", `<style>.wrap { position: relative; } .tip { display: none; position: absolute; top: 100%; background: #222; color: #fff; } .wrap:hover .tip { display: block; }</style>
      <span class="wrap"><button type="button" aria-describedby="tip">Help</button><span class="tip" role="tooltip" id="tip">We never share your email</span></span><h1>`);
  const HOVER_RULE = "rule.hover.content-on-hover";

  it("runs, puts the page back and reports a tooltip Escape can't dismiss as suspected 1.4.13, never confirmed", async () => {
    const page = await openPage(TOOLTIP);
    const before = await prepareForm(page);
    const plain = await audit(page, at("hover-plain"));
    const result = await audit(page, { ...at("hover-form"), probes: ["hover"] });
    const after = await pageState(page);
    await page.context().close();

    expect(after).toEqual(before);
    expect(result.flow.status).toBe("completed");
    expect(result.probes).toEqual({ ran: ["hover"], focusRestored: true, scrollRestored: true, fieldsRestored: true });
    const hover = result.findings.filter((finding) => finding.rule.id === HOVER_RULE);
    expect(hover.map((finding) => [finding.verdict, finding.wcag, finding.element?.role, finding.element?.name, finding.evidenceStrength])).toEqual([["suspected_failure", ["1.4.13"], "button", "Help", "browser_interaction"]]);
    expect(hover[0]!.observed).toMatch(/Escape didn't dismiss it, and it covers other content/);
    expect(result.confirmed.filter((finding) => finding.rule.id === HOVER_RULE)).toEqual([]);
    // The other rules' findings are the view audit's, unchanged by the probe.
    expect(result.findings.filter((finding) => finding.rule.id !== HOVER_RULE).map((finding) => finding.rule.id).sort()).toEqual(plain.findings.map((finding) => finding.rule.id).sort());
  });

  it("reports 1.4.13 not tested, with the reason, when the probe wasn't asked for", async () => {
    const page = await openPage(TOOLTIP);
    const result = await audit(page, at("hover-off"));
    await page.context().close();
    expect(result.notTested.filter((entry) => entry.ruleId === HOVER_RULE)).toEqual([{ ruleId: HOVER_RULE, ruleVersion: 1, criteria: ["1.4.13"], reason: expect.stringMatching(/opt-in hover probe \(probes: \["hover"\]\)/) }]);
    expect(result.coverage.filter((entry) => entry.wcag === "1.4.13").map((entry) => [entry.outcome, entry.reason])).toEqual([["not_tested", expect.stringMatching(/opt-in hover probe/)]]);
  });

  it("reports 1.4.13 not tested, with the reason, when the probe ran and nothing appeared", async () => {
    const page = await openPage(FORM);
    const result = await audit(page, { ...at("hover-nothing"), probes: ["hover"] });
    await page.context().close();
    expect(result.findings.filter((finding) => finding.rule.id === HOVER_RULE)).toEqual([]);
    expect(result.coverage.filter((entry) => entry.wcag === "1.4.13").map((entry) => [entry.outcome, entry.reason])).toEqual([["not_tested", PROBE_REASONS.noHoverContent]]);
  });
});

describe("the widgets probe", () => {
  it("runs, puts the page back and judges nothing until the widget rules are in kb/rules", async () => {
    const page = await openPage(FORM.replace("<h1>", `<div role="tablist" aria-label="Plans"><button role="tab" aria-selected="true">Monthly</button><button role="tab" aria-selected="false">Yearly</button></div><h1>`));
    const before = await prepareForm(page);
    const plain = await audit(page, at("widgets-plain"));
    const result = await audit(page, { ...at("widgets-form"), probes: ["widgets"] });
    const after = await pageState(page);
    await page.context().close();

    expect(after).toEqual(before);
    expect(result.flow.status).toBe("completed");
    expect(result.probes).toEqual({ ran: ["widgets"], focusRestored: true, scrollRestored: true, fieldsRestored: true });
    expect(result.findings.map((finding) => finding.rule.id).sort()).toEqual(plain.findings.map((finding) => finding.rule.id).sort());
  });
});

describe("the inputs probe (decision #96)", () => {
  it("runs only when named, puts the page back and passes 3.2.2 on a select that changes no context (#203)", async () => {
    const page = await openPage(FORM.replace("<h1>", `<label>Plan <select name="plan"><option>Basic</option><option>Team</option></select></label><h1>`));
    const before = await prepareForm(page);
    const plain = await audit(page, at("inputs-plain"));
    const result = await audit(page, { ...at("inputs-form"), probes: ["inputs"] });
    const after = await pageState(page);
    const plan = await page.evaluate(() => document.querySelector("select")!.selectedIndex);
    await page.context().close();

    expect(plan).toBe(0);

    expect(after).toEqual(before);
    expect(plain.probes).toBeUndefined();
    expect(result.flow.status).toBe("completed");
    expect(result.probes).toEqual({ ran: ["inputs"], focusRestored: true, scrollRestored: true, fieldsRestored: true });
    expect(result.findings.map((finding) => finding.rule.id).sort()).toEqual(plain.findings.map((finding) => finding.rule.id).sort());
    // Without the probe 3.2.2 is not tested, with why; with it, the select is changed and put back, and it passes.
    expect(plain.notTested.find((entry) => entry.ruleId === "rule.context.on-input")?.reason).toMatch(/^needs the opt-in input-change probe/);
    expect(result.notTested.map((entry) => entry.ruleId)).not.toContain("rule.context.on-input");
    expect(result.coverage.filter((entry) => entry.ruleId === "rule.context.on-input").map((entry) => [entry.wcag, entry.outcome])).toEqual([["3.2.2", "pass"]]);
  });
});

describe("probes option", () => {
  it("refuses a probe it doesn't know before touching the page", async () => {
    const page = await openPage(FORM);
    await expect(audit(page, { ...at("unknown-probe"), probes: ["keybaord" as "keyboard"] })).rejects.toThrow(/unknown probe "keybaord"/);
    await page.context().close();
  });
});
