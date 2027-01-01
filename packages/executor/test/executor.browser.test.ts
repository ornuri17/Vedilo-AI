// The executor on small inline pages written from the milestone 3 plan, never from fixtures: the
// approval gate, material change, target resolution, the guards, view-level steps, the loop stop,
// and traces. Every outcome here is a test failure, a parked flow or an observation, never a finding.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { captureTree, MemoryEvidenceStore, resolveTarget } from "@vedilo/capture";
import { loadGuards, loadRules, type Guards } from "@vedilo/kb";
import { planHash, validatePlan, type Plan, type PlanApproval, type PlanFlow, type PlanStep, type ValidPlan } from "@vedilo/shared";
import { toneWav } from "../../capture/test/helpers.ts";
import { runPlan, type PlanRun } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const loadedGuards = loadGuards(join(ROOT, "kb/guards"));
if (!loadedGuards.ok) throw new Error(loadedGuards.issues.join("\n"));
const guards: Guards = loadedGuards.guards;

const APP = "https://app.test";
const VIEWPORT = { width: 1000, height: 700 };
const ENVIRONMENT = { browser: "chromium", userAgent: "test", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

function opener(body: string, url = `${APP}/`) {
  return async () => {
    const context = await browser.newContext({ viewport: VIEWPORT });
    const page = await context.newPage();
    await page.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
    await page.goto(url);
    return { page, close: () => context.close() };
  };
}

const step = (id: string, fields: Partial<PlanStep> & Pick<PlanStep, "action" | "risk">): PlanStep => ({ id, intent: `step ${id}`, pre: [], post: [], settleBudgetMs: 500, retryBudgetMs: 500, expect: [], ...fields });
const flow = (id: string, steps: PlanStep[], extra: Partial<PlanFlow> = {}): PlanFlow => ({ id, scenario: "valid-submit", goal: `flow ${id}`, dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps, ...extra });

function plan(flows: PlanFlow[], url = `${APP}/`): ValidPlan {
  const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_executor_test", target: { url, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-17T00:00:00Z", flows };
  const validation = validatePlan(candidate, rules);
  if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
  return validation.value;
}

const approve = (value: Plan, fingerprint: PlanApproval["fingerprint"] = []): PlanApproval => ({ planHash: planHash(value), kind: "fixture", approvedBy: "test", approvedAt: "2026-12-17T00:00:00Z", fingerprint });

async function execute(body: string, flows: PlanFlow[], options: { guards?: Guards; url?: string; planUrl?: string; fingerprint?: PlanApproval["fingerprint"] } = {}) {
  const value = plan(flows, options.planUrl ?? options.url ?? `${APP}/`);
  const evidence = new MemoryEvidenceStore("run_executor_test");
  const run = await runPlan(value, approve(value, options.fingerprint), { runId: "run_executor_test", open: opener(body, options.url), evidence, environment: ENVIRONMENT, guards: options.guards ?? guards, allowFixtureApprovals: true });
  return { run, evidence };
}

const status = (run: PlanRun) => Object.fromEntries(run.flows.map((entry) => [entry.flowId, entry.status]));
const reasons = (run: PlanRun) => run.testFailures.map((failure) => `${failure.flowId}:${failure.reason}`);

const FORM = `<main><form onsubmit="event.preventDefault(); document.getElementById('done').textContent = 'Thanks, all done.'">
  <label for="e">Work email</label><input id="e" type="email" autocomplete="email">
  <label for="p">Password</label><input id="p" type="password" autocomplete="new-password">
  <button>SUBMIT_NAME</button></form><p id="done" role="status"></p></main>`;
const form = (name: string, extra = "") => FORM.replace("SUBMIT_NAME", name).replace("</main>", `${extra}</main>`);
const fillAndSubmit = [step("s1", { action: { type: "fill-view", variant: "valid" }, risk: "type" }), step("s2", { action: { type: "submit-view" }, risk: "submit" })];

describe("approval", () => {
  it("refuses a plan whose approval is for another version", async () => {
    const value = plan([flow("f", fillAndSubmit)]);
    const approval = { ...approve(value), planHash: "0".repeat(64) };
    await expect(runPlan(value, approval, { runId: "r", open: opener(form("Create account")), evidence: new MemoryEvidenceStore("r"), environment: ENVIRONMENT, guards })).rejects.toThrow(/different version/);
  });

  it("accepts a fixture approval only for pages on the loopback fixture server", async () => {
    const value = plan([flow("f", fillAndSubmit)]);
    await expect(runPlan(value, approve(value), { runId: "r", open: opener(form("Create account")), evidence: new MemoryEvidenceStore("r"), environment: ENVIRONMENT, guards })).rejects.toThrow(/fixture server/);
  });

  it("voids the approval when a fingerprinted target changed, and runs nothing", async () => {
    const { run } = await execute(form("Create account"), [flow("f", fillAndSubmit)], { fingerprint: [{ target: { role: "button", name: "Create account" }, key: "not-the-key" }] });
    expect(reasons(run)).toEqual(["f:site_changed"]);
    expect(run.testFailures[0]!.evidence).toEqual([expect.objectContaining({ kind: "tree_diff" })]);
    expect(run.observations).toEqual([]);
  });
});

// A native player (#289): the browser builds its controls a moment after load and renames play to
// pause while it plays. A 60 px wide audio player shows what an early snapshot holds: only the
// scrubber and "show more media controls".
const TONE = `data:audio/wav;base64,${toneWav(2).toString("base64")}`;
const CLIP = `data:video/webm;base64,${readFileSync(new URL("../../capture/test/media/tone-and-picture.webm", import.meta.url)).toString("base64")}`;
const audio = (style = "") => `<figure><audio src="${TONE}" controls style="${style}"></audio></figure>`;
const video = (autoplay: boolean) => `<figure><video src="${CLIP}" controls muted loop ${autoplay ? "autoplay" : ""} style="width: 400px"></video></figure>`;

/** The fingerprint of `targets` on `body` once every one of them resolves there, as approval takes it. */
async function fingerprintOn(body: string, targets: PlanApproval["fingerprint"][number]["target"][]): Promise<PlanApproval["fingerprint"]> {
  const session = await opener(body)();
  try {
    for (let tries = 0; ; tries++) {
      const { snapshot } = await captureTree(session.page);
      const resolved = targets.map((target) => resolveTarget(snapshot, target));
      if (resolved.every((resolution) => resolution.ok)) return targets.map((target, index) => ({ target, key: (resolved[index] as { key: string }).key }));
      if (tries === 40) throw new Error(`not every target resolves on the approval page: ${JSON.stringify(resolved)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    await session.close();
  }
}

/** The names of the controls in the player of the page's one media element. */
async function playerControls(body: string): Promise<string[]> {
  const session = await opener(body)();
  try {
    const { snapshot } = await captureTree(session.page);
    const media = snapshot.order.find((key) => ["audio", "video"].includes(snapshot.nodes[key]!.dom?.tag ?? ""))!;
    return snapshot.nodes[media]!.children.map((key) => snapshot.nodes[key]!.name);
  } finally {
    await session.close();
  }
}

describe("approval of a page with a native media player (#289)", () => {
  const button = (name: string) => ({ role: "button", name });
  const cases = [
    {
      name: "the player now holds only the scrubber and \"show more media controls\"",
      approved: form("Create account", audio()), live: form("Create account", audio("width: 60px")),
      targets: [button("play"), button("mute"), { role: "slider", name: "audio time scrubber" }, button("show more media controls")],
      missing: ["play", "mute"],
    },
    {
      name: "the player that played at approval (pause) is paused now (play)",
      approved: form("Create account", video(true)), live: form("Create account", video(false)),
      targets: [button("pause")],
      missing: ["pause"],
    },
  ];
  for (const example of cases) {
    it(`keeps the approval when ${example.name}`, { timeout: 60_000 }, async () => {
      const fingerprint = await fingerprintOn(example.approved, [...example.targets, button("Create account")]);
      const live = await playerControls(example.live);
      for (const name of example.missing) expect(live).not.toContain(name);
      const { run } = await execute(example.live, [flow("f", fillAndSubmit)], { fingerprint });
      expect(reasons(run)).toEqual([]);
      expect(status(run)).toEqual({ f: "completed" });
    });
  }

  it("still voids the approval when a control outside the player is gone", { timeout: 60_000 }, async () => {
    const fingerprint = await fingerprintOn(form("Create account", `${audio()}<p><button type="button">Help</button></p>`), [button("play"), button("Help")]);
    const { run } = await execute(form("Create account", audio()), [flow("f", fillAndSubmit)], { fingerprint });
    expect(reasons(run)).toEqual(["f:site_changed"]);
    expect(run.testFailures[0]!.detail).toMatch(/button "Help" no longer resolves/);
  });

  it("still voids the approval when the media element itself is gone", { timeout: 60_000 }, async () => {
    const fingerprint = await fingerprintOn(form("Create account", audio()), [button("play")]);
    const { run } = await execute(form("Create account"), [flow("f", fillAndSubmit)], { fingerprint });
    expect(reasons(run)).toEqual(["f:site_changed"]);
  });
});

describe("the step loop", () => {
  it("fills and submits a form by keyboard, with a trace for every step", async () => {
    const { run, evidence } = await execute(form("Create account"), [flow("f", fillAndSubmit)]);
    expect(status(run)).toEqual({ f: "completed" });
    expect(run.observations.map((observation) => observation.context.action?.type)).toEqual(["type", "keyboard"]);
    for (const observation of run.observations) expect(observation.browser.evidence.some((ref) => ref.kind === "trace_step")).toBe(true);
    expect(run.traces.map((trace) => [trace.planStepId, trace.outcome])).toEqual([["s1", "ran"], ["s2", "ran"]]);
    expect(run.traces[1]!.resolution).toMatchObject({ outcome: "resolved", matches: 1 });
    expect(run.traces[1]!.focus).toMatchObject({ method: "keyboard", landed: true });
    expect(run.traces[0]!.viewTargets).toEqual([{ role: "textbox", name: "Work email" }, { role: "textbox", name: "Password" }]);
    // Traces record value sources, never the values typed.
    const traces = [...evidence.items].filter(([ref]) => ref.includes("/trace_step/")).map(([, content]) => String(content)).join("\n");
    expect(traces).not.toMatch(/Correct-horse|sam\.lee/);
  });

  it("stops on a target that resolves to two elements", async () => {
    const { run } = await execute(form("Continue", `<button>Continue</button>`), [flow("f", [step("s1", { action: { type: "keyboard", keys: ["Enter"] }, risk: "submit", target: { role: "button", name: "Continue" } })])]);
    expect(reasons(run)).toEqual(["f:ambiguous_target"]);
  });

  it("parks a flow whose target is disabled, and the flows that depend on it", async () => {
    const body = form("Create account").replace("<button>", "<button disabled>");
    const { run } = await execute(body, [flow("f", fillAndSubmit), flow("g", fillAndSubmit, { dependsOn: ["f"] })]);
    expect(status(run)).toEqual({ f: "parked", g: "parked" });
    expect(run.testFailures).toEqual([]);
  });

  it("uses the pointer only when the step allows it", async () => {
    const body = `<main><form onsubmit="event.preventDefault()"><label for="a">Full name</label><input id="a"><div id="go" onclick="document.getElementById('s').textContent='Sent'" style="cursor:pointer">Create account</div></form><p id="s" role="status"></p></main>`;
    const strict = await execute(body, [flow("f", [step("s1", { action: { type: "submit-view" }, risk: "submit" })])]);
    const activation = (run: PlanRun) => run.observations[0]!.browser.probes.filter((probe) => probe.kind === "activation").map((probe) => probe.kind === "activation" && probe.via);
    expect(activation(strict.run)).not.toContain("pointer");
    const loose = await execute(body, [flow("f", [step("s1", { action: { type: "submit-view" }, risk: "submit", pointerFallback: true })])]);
    expect(activation(loose.run)).toContain("pointer");
  });

  it("runs onNewView steps for each new view of fields, and records the submit that led there as next-step", async () => {
    const body = `<main>
      <form id="one" onsubmit="event.preventDefault(); this.hidden = true; document.getElementById('two').hidden = false; document.getElementById('t2').focus()">
        <label for="e">Work email</label><input id="e" type="email" autocomplete="email"><button>Next</button></form>
      <form id="two" hidden onsubmit="event.preventDefault(); document.getElementById('done').textContent = 'Welcome aboard.'">
        <h2 id="t2" tabindex="-1">About you</h2><label for="n">Full name</label><input id="n" autocomplete="name"><button>Create account</button></form>
      <p id="done" role="status"></p></main>`;
    const multi = flow("f", fillAndSubmit, { onNewView: [step("n1", { action: { type: "fill-view", variant: "valid" }, risk: "type" }), step("n2", { action: { type: "submit-view" }, risk: "submit" })] });
    const { run } = await execute(body, [multi]);
    expect(status(run)).toEqual({ "f/next-step": "completed", f: "completed" });
    expect(run.observations.map((observation) => observation.context.scenario)).toEqual(["valid-submit", "next-step", "valid-submit", "valid-submit"]);
    expect(run.traces.map((trace) => trace.planStepId)).toEqual(["s1", "s2", "n1", "n2"]);
  });

  it("gives each follow-up its parent's id, and doesn't count it complete when the parent fails", async () => {
    const body = `<main>
      <form id="one" onsubmit="event.preventDefault(); this.hidden = true; document.getElementById('two').hidden = false; document.getElementById('t2').focus()">
        <label for="e">Work email</label><input id="e" type="email" autocomplete="email"><button>Next</button></form>
      <form id="two" hidden onsubmit="event.preventDefault()">
        <h2 id="t2" tabindex="-1">About you</h2><label for="n">Full name</label><input id="n" autocomplete="name"><button>Continue</button><button>Continue</button></form></main>`;
    const next = [step("n1", { action: { type: "keyboard", keys: ["Enter"] }, risk: "submit", target: { role: "button", name: "Continue" } })];
    const { run } = await execute(body, [flow("f", fillAndSubmit, { onNewView: next }), flow("g", fillAndSubmit, { onNewView: next })]);
    expect(status(run)).toEqual({ f: "test_failure", "f/next-step": "test_failure", g: "test_failure", "g/next-step": "test_failure" });
    expect(reasons(run)).toEqual(["f:ambiguous_target", "g:ambiguous_target"]);
  });
});

describe("guards", () => {
  it("blocks a control whose name makes it an outbound message, unless the flow allows it", async () => {
    const blocked = await execute(form("Send invitations"), [flow("f", fillAndSubmit)]);
    expect(reasons(blocked.run)).toEqual(["f:blocked_risk_class"]);
    expect(blocked.run.traces.at(-1)!.risk).toMatchObject({ declared: "submit", inferred: "outbound_message", effective: "outbound_message" });

    const allowed = await execute(form("Send invitations"), [flow("f", fillAndSubmit, { allowedSensitiveActions: ["outbound_message"] })]);
    expect(status(allowed.run)).toEqual({ f: "completed" });
  });

  it("never activates a delete control, whatever the plan says", async () => {
    const { run } = await execute(form("Delete account"), [flow("f", fillAndSubmit)]);
    expect(reasons(run)).toEqual(["f:blocked_risk_class"]);
  });

  it("stops typing at a documented CAPTCHA widget, but still reads the view", async () => {
    const body = form("Create account", `<div class="h-captcha" data-sitekey="test"></div>`);
    const { run } = await execute(body, [flow("read", [step("s1", { action: { type: "probe", probe: "browse-walk" }, risk: "read" })], { scenario: "initial-state" }), flow("f", fillAndSubmit)]);
    expect(status(run)).toEqual({ read: "completed", f: "test_failure" });
    expect(reasons(run)).toEqual(["f:captcha"]);
  });

  it("gates the auth wall on the risk the action carries, not only on what the plan declares", async () => {
    // A plan that declares a typing step as read is rejected by validatePlan; the executor holds
    // the line on its own all the same, so the guard doesn't depend on who wrote the plan.
    const body = form("Create account", `<div class="h-captcha" data-sitekey="test"></div>`);
    const underDeclared = { ...fillAndSubmit[0]!, risk: "read" as const };
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_under_declared", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-18T00:00:00Z", flows: [flow("f", [underDeclared])] };
    expect(validatePlan(candidate, rules)).toMatchObject({ ok: false, issues: [expect.objectContaining({ code: "RISK_BELOW_ACTION" })] });
    const evidence = new MemoryEvidenceStore("run_executor_test");
    const run = await runPlan(candidate as ValidPlan, approve(candidate), { runId: "run_executor_test", open: opener(body), evidence, environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(reasons(run)).toEqual(["f:captcha"]);
    expect(run.observations).toEqual([]);
  });

  it("stops at text asking for a transcription test", async () => {
    const body = form("Create account", `<fieldset><legend>Security check</legend><p>Type the characters you see in the image.</p><label for="c">Characters</label><input id="c"></fieldset>`);
    const { run } = await execute(body, [flow("f", fillAndSubmit)]);
    expect(reasons(run)).toEqual(["f:captcha"]);
  });

  it("stops at a password page on another origin (SSO)", async () => {
    const body = `<main><form><label for="u">Username</label><input id="u"><label for="p">Password</label><input id="p" type="password"><button>Sign in</button></form></main>`;
    const { run } = await execute(body, [flow("f", fillAndSubmit)], { url: "https://idp.test/login", planUrl: `${APP}/` });
    expect(reasons(run)).toEqual(["f:sso"]);
  });

  it("stops a flow that keeps returning to the same view", async () => {
    const body = `<main>
      <form id="one" onsubmit="event.preventDefault(); this.hidden = true; document.getElementById('two').hidden = false">
        <label for="e">Work email</label><input id="e" type="email" autocomplete="email"><button>Next</button></form>
      <form id="two" hidden onsubmit="event.preventDefault(); this.hidden = true; document.getElementById('one').hidden = false">
        <label for="n">Full name</label><input id="n" autocomplete="name"><button>Create account</button></form></main>`;
    const multi = flow("f", fillAndSubmit, { onNewView: [step("n1", { action: { type: "fill-view", variant: "valid" }, risk: "type" }), step("n2", { action: { type: "submit-view" }, risk: "submit" })] });
    const { run } = await execute(body, [multi]);
    expect(reasons(run)).toEqual(["f:budget_exceeded"]);
    expect(run.testFailures[0]!.detail).toMatch(/^loop/);
    // The stop is the loop guard's, recorded with its id and version on the trace it cites.
    const stopped = run.traces.filter((trace) => trace.outcome === "stopped");
    expect(stopped).toHaveLength(1);
    expect(stopped[0]!.guards.filter((decision) => decision.result === "stop")).toEqual([expect.objectContaining({ guard: "guard.budgets", version: 1 })]);
    expect(run.testFailures[0]!.evidence).toEqual([expect.objectContaining({ kind: "trace_step" })]);
  });

  it("stops a flow that runs out of steps", async () => {
    const tight: Guards = { ...guards, budgets: { ...guards.budgets, perFlow: { ...guards.budgets.perFlow, maxSteps: 1 } } };
    const { run } = await execute(form("Create account"), [flow("f", fillAndSubmit)], { guards: tight });
    expect(reasons(run)).toEqual(["f:budget_exceeded"]);
    expect(run.observations).toHaveLength(1);
  });
});

describe("the hover-content probe", () => {
  const TOOLTIP = `<style>.wrap { position: relative; } .tip { display: none; position: absolute; top: 100%; background: #222; color: #fff; }
    .wrap:hover .tip { display: block; }</style>
    <main><span class="wrap"><button aria-describedby="tip">Help</button><span class="tip" role="tooltip" id="tip">Opens our help pages</span></span><p>Text</p></main>`;
  const hover = flow("hover", [step("s1", { action: { type: "probe", probe: "hover-content" }, risk: "read" })], { scenario: "initial-state" });

  it("runs as a read step and records what appeared, with the view as the probe found it", async () => {
    const { run } = await execute(TOOLTIP, [hover]);
    expect(status(run)).toEqual({ hover: "completed" });
    const [observation] = run.observations;
    expect(observation!.browser.probes.map((probe) => probe.kind === "hover-content" && [probe.via, probe.dismissible])).toEqual([["pointer", false]]);
    expect(Object.values(observation!.browser.after.nodes).some((node) => node.role === "tooltip")).toBe(false);
  });

  it("ends the flow in environment_error when the page can't be put back", async () => {
    const sticky = TOOLTIP.replace(".wrap:hover .tip", ".wrap.open .tip").replace("</main>", `</main><script>document.querySelector(".wrap").addEventListener("mouseenter", (event) => event.currentTarget.classList.add("open"));</script>`);
    const { run } = await execute(sticky, [hover]);
    expect(reasons(run)).toEqual(["hover:environment_error"]);
    expect(run.testFailures[0]!.detail).toMatch(/hover probe couldn't put the page back/);
    expect(run.observations).toEqual([]);
  });
});

describe("the widget-keys probe", () => {
  const MENU = (closes: boolean) => `<main><button type="button" id="b" aria-haspopup="menu" aria-expanded="false">Actions</button>
    <ul role="menu" id="m" hidden><li role="menuitem" tabindex="-1">Rename</li><li role="menuitem" tabindex="-1">Delete</li></ul></main>
    <script>
      const b = document.getElementById("b"), m = document.getElementById("m"), items = [...m.children];
      b.addEventListener("click", () => { m.hidden = false; b.setAttribute("aria-expanded", "true"); items[0].focus(); });
      m.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown") items[(items.indexOf(document.activeElement) + 1) % items.length].focus();
        if (${closes} && event.key === "Escape") { m.hidden = true; b.setAttribute("aria-expanded", "false"); b.focus(); }
      });
    </script>`;
  const widgets = flow("widgets", [step("s1", { action: { type: "probe", probe: "widget-keys" }, risk: "read" })], { scenario: "initial-state" });

  it("runs as a read step and records each widget, with the view as the probe found it", async () => {
    const { run } = await execute(MENU(true), [widgets]);
    expect(status(run)).toEqual({ widgets: "completed" });
    const [observation] = run.observations;
    expect(observation!.browser.probes.map((probe) => probe.kind === "widget-keys" && [probe.widget, probe.popup?.opened, probe.keyReached.length])).toEqual([["menu-button", true, 2]]);
    expect(Object.values(observation!.browser.after.nodes).some((node) => node.role === "menu")).toBe(false);
  });

  it("ends the flow in environment_error when the page can't be put back", async () => {
    const { run } = await execute(MENU(false), [widgets]);
    expect(reasons(run)).toEqual(["widgets:environment_error"]);
    expect(run.testFailures[0]!.detail).toMatch(/widget-keys probe couldn't put the page back/);
  });
});

describe("the dialog-focus probe", () => {
  const DIALOG = `<main><button type="button" id="open">Terms</button><button type="button">Other</button></main>
    <div role="dialog" aria-modal="true" aria-label="Terms" id="d" hidden><button type="button" id="close">Close</button></div>
    <script>
      const open = document.getElementById("open"), d = document.getElementById("d");
      open.addEventListener("click", () => { d.hidden = false; document.getElementById("close").focus(); });
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") { d.hidden = true; open.focus(); } });
    </script>`;
  const target = (name: string) => ({ role: "button", name });
  const dialog = (name: string) => flow("dialog", [step("s1", { target: target(name), action: { type: "probe", probe: "dialog-focus" }, risk: "submit", pre: [{ kind: "target-resolves", target: target(name) }] })], { scenario: "open-dialog" });

  it("needs a target and carries submit risk, like the trap probe", () => {
    const bare = { format: "ally-ai.plan/v1" as const, planId: "p", target: { url: `${APP}/`, classification: "form" as const, confidence: 1 }, source: "reference-planner" as const, createdAt: "2026-12-17T00:00:00Z" };
    const issues = (steps: PlanStep[]) => { const result = validatePlan({ ...bare, flows: [flow("f", steps, { scenario: "open-dialog" })] }, rules); return result.ok ? [] : result.issues.map((issue) => issue.code); };
    expect(issues([step("s1", { action: { type: "probe", probe: "dialog-focus" }, risk: "submit" })])).toContain("TARGET_REQUIRED");
    expect(issues([step("s1", { target: target("Terms"), action: { type: "probe", probe: "dialog-focus" }, risk: "read" })])).toContain("RISK_BELOW_ACTION");
  });

  it("opens the dialog from its target, records where focus went, and skips a target that opens nothing", async () => {
    const { run } = await execute(DIALOG, [dialog("Terms")]);
    expect(status(run)).toEqual({ dialog: "completed" });
    expect(run.observations[0]!.browser.probes).toEqual([expect.objectContaining({ kind: "dialog-focus", modal: true, focusInside: true, closedByEscape: true, focusReturned: true })]);
    const none = await execute(DIALOG, [dialog("Other")]);
    expect(none.run.observations).toEqual([]);
    expect(none.run.traces.map((trace) => trace.outcome)).toEqual(["skipped"]);
  });
});

describe("the view-facts probe", () => {
  const facts = flow("facts", [step("s1", { action: { type: "probe", probe: "view-facts" }, risk: "read" })], { scenario: "initial-state" });

  it("runs as a read step with no target and records the page's facts with the view", async () => {
    const { run } = await execute(`<main><a href="#end">Skip</a><p id="end">Hello</p></main>`, [facts]);
    expect(status(run)).toEqual({ facts: "completed" });
    const [observation] = run.observations;
    expect(observation!.browser.facts?.page).toMatchObject({ lang: expect.any(String), media: [], skipLinks: [{ fragment: "end", targetExists: true, linkIndex: 0 }] });
    expect(observation!.browser.reading).toBeDefined();
  });
});

describe("the reflow and orientation probes", () => {
  const PAGE = `<style>@media (max-width: 600px) { nav { display: none; } }</style><nav><a href="#pricing">Pricing</a></nav><main><h1>Plans</h1><p>Choose a plan.</p></main>`;
  const screen = flow("screen", [
    step("s1", { action: { type: "probe", probe: "reflow" }, risk: "read" }),
    step("s2", { action: { type: "probe", probe: "orientation" }, risk: "read" }),
  ], { scenario: "initial-state" });

  it("run as read steps, each with the view at the run's size and its state on the probe", async () => {
    const { run } = await execute(PAGE, [screen]);
    expect(status(run)).toEqual({ screen: "completed" });
    expect(run.observations.map((observation) => observation.browser.after.viewport)).toEqual([VIEWPORT, VIEWPORT]);
    expect(run.observations.flatMap((observation) => observation.browser.probes.map((probe) => (probe.kind === "reflow" || probe.kind === "orientation") && [probe.kind, probe.state.id, probe.reached, probe.lost.length]))).toEqual([
      ["reflow", "small-320", true, 1],
      ["orientation", "portrait", true, 0],
    ]);
  });
});

describe("the clock-advance probe", () => {
  const clock = flow("clock", [step("s1", { action: { type: "probe", probe: "clock-advance" }, risk: "read" })], { scenario: "initial-state" });

  it("runs as a read step in a page of its own from the run's opener, and leaves the flow's page as it was", { timeout: 60_000 }, async () => {
    const PAGE = `<main><h1>Basket</h1><label>Notes <input id="notes" value="Typed"></label></main>
      <script>setTimeout(() => { location.href = "/timed-out"; }, 120000);</script>`;
    const value = plan([clock]);
    const open = opener(PAGE);
    let opened = 0;
    const counted = async () => {
      opened += 1;
      return open();
    };
    const run = await runPlan(value, approve(value), { runId: "run_clock", open: counted, evidence: new MemoryEvidenceStore("run_clock"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(status(run)).toEqual({ clock: "completed" });
    // One page for the flow, one for the probe.
    expect(opened).toBe(2);
    const [observation] = run.observations;
    expect(observation!.browser.probes).toEqual([expect.objectContaining({ kind: "time-limit", stopped: "change", elapsedMs: 5 * 60_000, changes: [{ kind: "navigation", sameOrigin: true }] })]);
    // The step's view is the flow's own page, which stayed where it was.
    expect(observation!.browser.after.url).toBe(`${APP}/`);
    expect(run.traces[0]!.risk.effective).toBe("read");
  });

  it("skips the step with the reason after the flow moved to another page, so no page's limit is cited on another", { timeout: 60_000 }, async () => {
    // The start page has a time limit. Its button moves the flow to /next as a client-side router
    // does (a URL change with no load), where the step's view is taken.
    const PAGE = `<main><h1 id="title">Start</h1><button onclick="history.pushState({}, '', '/next'); title.textContent = 'Next';">Continue</button></main>
      <script>setTimeout(() => { location.href = "/timed-out"; }, 120000);</script>`;
    const moved = flow("moved", [
      step("s1", { action: { type: "keyboard", keys: ["Enter"] }, risk: "submit", target: { role: "button", name: "Continue" } }),
      step("s2", { action: { type: "probe", probe: "clock-advance" }, risk: "read" }),
    ], { scenario: "initial-state" });
    const value = plan([moved]);
    const run = await runPlan(value, approve(value), { runId: "run_clock_moved", open: opener(PAGE), evidence: new MemoryEvidenceStore("run_clock_moved"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(status(run)).toEqual({ moved: "completed" });
    expect(run.testFailures).toEqual([]);
    expect(run.observations.at(-1)!.browser.after.url).toBe(`${APP}/next`);
    const clockTrace = run.traces.find((trace) => trace.planStepId === "s2")!;
    expect(clockTrace.outcome).toBe("skipped");
    expect(clockTrace.reasoning.at(-1)).toContain("the step's view is another page");
    expect(run.observations.flatMap((observation) => observation.browser.probes).filter((probe) => probe.kind === "time-limit")).toEqual([]);
  });
});

describe("the text-resize and text-spacing probes", () => {
  const PAGE = `<main><h1>Plans</h1><div style="width: 40%; height: 44px; overflow: hidden">Your plan renews on the first day of each month unless you cancel it before then.</div></main>`;
  const text = flow("text", [
    step("s1", { action: { type: "probe", probe: "text-resize" }, risk: "read" }),
    step("s2", { action: { type: "probe", probe: "text-spacing" }, risk: "read" }),
  ], { scenario: "initial-state" });

  it("run as read steps, each with the view at the run's size and its state on the probe", async () => {
    const { run } = await execute(PAGE, [text]);
    expect(status(run)).toEqual({ text: "completed" });
    expect(run.observations.map((observation) => observation.browser.after.viewport)).toEqual([VIEWPORT, VIEWPORT]);
    expect(run.observations.flatMap((observation) => observation.browser.probes.map((probe) => (probe.kind === "text-resize" || probe.kind === "text-spacing") && [probe.kind, probe.state.id, probe.reached, probe.clipped.length]))).toEqual([
      ["text-resize", "zoom-200", true, 1],
      ["text-spacing", "text-spacing", true, 0],
    ]);
  });
});

describe("the input-change probe (decision #96)", () => {
  const PAGE = `<main><h1>Plans</h1><form action="/done"><label>Plan <select name="plan"><option>Basic</option><option>Team</option></select></label><button>Apply</button></form></main>`;
  const inputs = flow("inputs", [step("s1", { action: { type: "probe", probe: "input-change" }, risk: "submit" })], { scenario: "fill-form" });

  it("runs as a submit step: it changes the select by keyboard and puts it back", async () => {
    const { run } = await execute(PAGE, [inputs]);
    expect(status(run)).toEqual({ inputs: "completed" });
    expect(run.traces[0]!.risk.effective).toBe("submit");
    expect(run.observations[0]!.browser.probes).toEqual([expect.objectContaining({ kind: "input-change", skipped: [], changes: [expect.objectContaining({ control: "select", press: "ArrowDown", changed: true })] })]);
    expect(run.observations[0]!.browser.probes[0]).not.toHaveProperty("changes.0.contextChange");
  });

  it("can't be declared as a read step", () => {
    const declared = { ...inputs, steps: [{ ...inputs.steps[0]!, risk: "read" as const }] };
    const checked = validatePlan({ ...plan([inputs]), flows: [declared] }, rules);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.issues.map((issue) => issue.code)).toContain("RISK_BELOW_ACTION");
  });
});
