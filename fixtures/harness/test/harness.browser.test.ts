// The generic harness on inline pages: submit discovery and its fallbacks, and, through the
// reference planner and the executor, test failures for a submit control that doesn't resolve,
// parking for a disabled one, dialog discovery and next-step detection; then the planner choice:
// discovery by default, which plans the same flows on a sign-up form and asks rather than guesses
// on a view no pattern entry matches. The runPage cases pin the reference planner, since several
// of their pages are views the seed entries don't cover (#141). The pages are written from the
// harness's own rules, not copied from fixtures.

import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, MemoryEvidenceStore } from "@vedilo/capture";
import { primaryContainer, submitControl } from "@vedilo/discovery";
import { DEFAULT_PLANNER, runPage, type PageRun, type Planner } from "../src/run.ts";

const ORIGIN = "https://harness.test";
const VIEWPORT = { width: 1000, height: 700 };
const ENVIRONMENT = { browser: "chromium", userAgent: "test", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

async function openPage(body: string) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
  await page.goto(`${ORIGIN}/`);
  return { page, close: () => context.close() };
}

function run(body: string, planner?: Planner): Promise<PageRun> {
  return runPage({ runId: "run_harness_test", open: () => openPage(body), evidence: new MemoryEvidenceStore("run_harness_test"), environment: ENVIRONMENT, planner: planner ?? "reference", allowFixtureApprovals: true });
}

async function discoveredSubmit(body: string): Promise<string | undefined> {
  const { page, close } = await openPage(body);
  const { snapshot } = await captureTree(page);
  await close();
  const key = submitControl(snapshot, primaryContainer(snapshot));
  return key ? snapshot.nodes[key]!.name || snapshot.nodes[key]!.text : undefined;
}

const status = (pageRun: PageRun) => Object.fromEntries(pageRun.flows.map((flow) => [flow.flowId, flow.status]));

describe("submit discovery", () => {
  it("takes the form's submit button, even when other buttons follow it", async () => {
    expect(await discoveredSubmit(`
      <form><label for="a">Full name</label><input id="a"><button>Create account</button><button type="button">Help</button></form>`)).toBe("Create account");
  });

  it("falls back to the last activatable element: a button, or an element presented as one", async () => {
    expect(await discoveredSubmit(`
      <form><label for="a">Full name</label><input id="a"><button type="button">Show terms</button>
      <div id="go" style="cursor: pointer">Sign up</div></form>
      <script>document.getElementById("go").addEventListener("click", () => {});</script>`)).toBe("Sign up");
    expect(await discoveredSubmit(`
      <form><label for="a">Full name</label><input id="a"><button type="button">Send</button></form>`)).toBe("Send");
  });

  it("only considers controls inside the form, even when activatable elements follow it", async () => {
    const after = `
      <button type="button">Chat with us</button>
      <div id="outside" style="cursor: pointer">Get the app</div>
      <script>document.getElementById("outside").addEventListener("click", () => {});</script>`;
    expect(await discoveredSubmit(`
      <form><label for="a">Full name</label><input id="a"><button type="button">Send</button></form>${after}`)).toBe("Send");
    expect(await discoveredSubmit(`
      <form><label for="a">Full name</label><input id="a">
      <div id="go" style="cursor: pointer">Sign up</div></form>${after}
      <script>document.getElementById("go").addEventListener("click", () => {});</script>`)).toBe("Sign up");
    // Nothing activatable inside: nothing is found, rather than a control borrowed from outside.
    expect(await discoveredSubmit(`<form><label for="a">Full name</label><input id="a"></form>${after}`)).toBeUndefined();
  });

  it("works in the form with the most fields, not in a search box elsewhere", async () => {
    expect(await discoveredSubmit(`
      <header><form role="search"><label for="q">Search</label><input id="q"><button>Go</button></form></header>
      <main><form><label for="a">Full name</label><input id="a"><label for="b">Work email</label><input id="b" type="email"><button>Join</button></form></main>`)).toBe("Join");
  });
});

describe("runPage", () => {
  const FORM = (button: string, extra = "") => `
    <main>
      <form id="f" novalidate>
        <label for="a">Full name</label><input id="a" autocomplete="name" required>
        <label for="b">Password</label><input id="b" type="password" autocomplete="new-password" required>
        ${button}
      </form>
      ${extra}
    </main>
    <div id="msg" role="status"></div>
    <script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("msg").textContent = "Submitted."; });</script>`;

  it("runs every scenario in order on an ordinary form, and probes paste on the password", async () => {
    const pageRun = await run(FORM("<button>Create account</button>"));
    expect(pageRun.flows.map((flow) => flow.scenario)).toEqual(["initial-state", "initial-state", "keyboard-traversal", "fill-form", "empty-submit", "invalid-submit", "valid-submit"]);
    expect(Object.values(status(pageRun))).toEqual(Array(7).fill("completed"));
    expect(pageRun.testFailures).toEqual([]);
    const fill = pageRun.observations.find((observation) => observation.context.scenario === "fill-form")!;
    expect(fill.browser.probes.filter((probe) => probe.kind === "paste")).toHaveLength(1);
    const submits = pageRun.observations.filter((observation) => observation.context.scenario.endsWith("-submit") && observation.context.action?.type !== "type");
    expect(submits.map((observation) => observation.browser.probes.find((probe) => probe.kind === "activation"))).toEqual(
      Array(3).fill(expect.objectContaining({ via: "keyboard", stateChanged: true })),
    );
  });

  it("reports an ambiguous submit control as a test failure, never a finding", async () => {
    const pageRun = await run(FORM("<button>Continue</button>", `<section aria-label="Work account"><button type="button">Continue</button></section>`));
    expect(status(pageRun)).toMatchObject({ "empty-submit": "test_failure", "invalid-submit": "test_failure", "valid-submit": "test_failure" });
    expect(pageRun.testFailures.map((failure) => failure.reason)).toEqual(["ambiguous_target", "ambiguous_target", "ambiguous_target"]);
    expect(pageRun.testFailures.every((failure) => failure.evidence.map((ref) => ref.kind).join() === "tree_diff,trace_step")).toBe(true);
  });

  it("parks the submit flows when the submit control is disabled", async () => {
    const pageRun = await run(FORM("<button disabled>Create account</button>"));
    expect(status(pageRun)).toMatchObject({ "empty-submit": "parked", "invalid-submit": "parked", "valid-submit": "parked" });
    expect(pageRun.testFailures).toEqual([]);
  });

  it("opens dialogs from the other buttons and runs the trap probe; a button that opens nothing adds no observation", async () => {
    const pageRun = await run(FORM("<button>Create account</button>", `
      <button id="open" type="button">Open help</button><button type="button">Do nothing</button>
      <div id="d" role="dialog" aria-label="Help" hidden><p>Help text.</p><button id="close" type="button">Close</button></div>
      <script>
        const $ = (id) => document.getElementById(id);
        $("open").addEventListener("click", () => { $("d").hidden = false; $("close").focus(); });
        $("close").addEventListener("click", () => { $("d").hidden = true; $("open").focus(); });
      </script>`));
    const dialogs = pageRun.observations.filter((observation) => observation.context.scenario === "open-dialog");
    // One trap observation and one dialog-focus observation, each from the button that opens the dialog.
    expect(dialogs).toHaveLength(2);
    expect(dialogs[0]!.browser.probes).toContainEqual(expect.objectContaining({ kind: "trap", escaped: true }));
    expect(dialogs[1]!.browser.probes).toContainEqual(expect.objectContaining({ kind: "dialog-focus", focusInside: true, closedByEscape: false, focusReturned: null }));
    // Each other button is its own flow on a fresh page, once for the trap probe and once for the
    // dialog-focus probe; the one that opens nothing ends with no observation.
    expect(pageRun.flows.filter((flow) => flow.scenario === "open-dialog").map((flow) => [flow.flowId, flow.status])).toEqual([
      ["open-dialog-1", "completed"],
      ["open-dialog-2", "completed"],
      ["dialog-focus-1", "completed"],
      ["dialog-focus-2", "completed"],
    ]);
  });

  it("records a valid submit that replaces the fields as next-step, then fills and submits the next view", async () => {
    const pageRun = await run(`
      <form id="one" novalidate aria-label="Sign-in details">
        <label for="e">Email address</label><input id="e" type="email" autocomplete="email">
        <button>Continue</button>
      </form>
      <form id="two" novalidate hidden aria-label="About you">
        <label for="n">Full name</label><input id="n" autocomplete="name">
        <button>Create account</button>
      </form>
      <div id="msg" role="status"></div>
      <script>
        const $ = (id) => document.getElementById(id);
        $("one").addEventListener("submit", (e) => { e.preventDefault(); if (!$("e").value.includes("@") || !$("e").value.includes(".")) return; $("one").hidden = true; $("two").hidden = false; $("n").focus(); });
        $("two").addEventListener("submit", (e) => { e.preventDefault(); $("msg").textContent = "Account created."; });
      </script>`);
    expect(status(pageRun)).toMatchObject({ "valid-submit": "completed", "valid-submit/next-step": "completed" });
    const step = pageRun.observations.find((observation) => observation.context.scenario === "next-step")!;
    expect(step.context.flowId).toBe("valid-submit/next-step");
    expect(step.browser.diff!.added.some((key) => step.browser.after.nodes[key]!.name === "Full name")).toBe(true);
    const finalSubmit = pageRun.observations.filter((observation) => observation.context.scenario === "valid-submit").at(-1)!;
    expect(finalSubmit.context.target).toMatchObject({ role: "button", name: "Create account" });
  });

  it("reports a form with nothing to submit it as target_not_found, even with buttons after the form", async () => {
    const pageRun = await run(`
      <main><form novalidate><label for="a">Full name</label><input id="a" autocomplete="name"></form></main>
      <footer><button type="button">Chat with us</button></footer>`);
    expect(status(pageRun)).toMatchObject({ "empty-submit": "test_failure", "invalid-submit": "test_failure", "valid-submit": "test_failure" });
    expect(pageRun.testFailures.map((failure) => failure.reason)).toEqual(["target_not_found", "target_not_found", "target_not_found"]);
  });

  it("plans no fill or submit flows for a page with no form, so nothing fails", async () => {
    const pageRun = await run(`<main><h1>Welcome</h1><p>Nothing to fill in.</p></main>`);
    expect(pageRun.flows.map((flow) => flow.scenario)).toEqual(["initial-state", "initial-state", "keyboard-traversal"]);
    expect(pageRun.testFailures).toEqual([]);
  });
});

describe("the planner", () => {
  const SIGN_UP = `
    <main>
      <form id="f" novalidate aria-label="Create your account">
        <label for="n">Full name</label><input id="n" autocomplete="name" required>
        <label for="e">Work email</label><input id="e" type="email" autocomplete="email" required>
        <label for="p">Password</label><input id="p" type="password" autocomplete="new-password" required>
        <button>Create account</button>
      </form>
    </main>
    <div id="msg" role="status"></div>
    <script>document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); document.getElementById("msg").textContent = "Submitted."; });</script>`;
  const defaultRun = (body: string) => runPage({ runId: "run_harness_test", open: () => openPage(body), evidence: new MemoryEvidenceStore("run_harness_test"), environment: ENVIRONMENT, allowFixtureApprovals: true });

  it("is discovery by default, and on a sign-up form runs the flows the reference planner runs", async () => {
    expect(DEFAULT_PLANNER).toBe("discovery");
    const discovered = await defaultRun(SIGN_UP);
    const reference = await run(SIGN_UP, "reference");
    expect(discovered.plan).toMatchObject({ source: "discovery", target: { classification: "pattern.forms.signup" } });
    expect(reference.plan.source).toBe("reference-planner");
    expect(discovered.approval.planHash).not.toBe(reference.approval.planHash);
    expect(discovered.flows.map(({ flowId, scenario, status: flowStatus }) => ({ flowId, scenario, flowStatus }))).toEqual(
      reference.flows.map(({ flowId, scenario, status: flowStatus }) => ({ flowId, scenario, flowStatus })),
    );
    expect(discovered.testFailures).toEqual([]);
    expect(discovered.observations.map((observation) => observation.context.scenario)).toEqual(reference.observations.map((observation) => observation.context.scenario));
  });

  it("stops with discovery's question on a view no pattern entry matches, where the reference planner plans", async () => {
    const page = `<main><h1>Welcome</h1><p>Nothing to fill in.</p></main>`;
    await expect(run(page, "discovery")).rejects.toThrow(/^discovery asks a question instead of planning https:\/\/harness\.test\/: .*"reason":"not-a-form"/);
    expect((await run(page, "reference")).plan.source).toBe("reference-planner");
  });
});
