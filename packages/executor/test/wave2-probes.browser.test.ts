// The wave 2 probes (decision #190) before their cards build them: a plan step that runs one ends
// its flow in a TestFailure environment_error, never a crash, an observation or a finding, and the
// other flows still run. Each card replaces its own test below with its probe's executor test.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore } from "@vedilo/capture";
import { loadGuards, loadRules } from "@vedilo/kb";
import { planHash, validatePlan, type Plan, type PlanFlow, type ProbeName, type RiskClass, type TargetRef } from "@vedilo/shared";
import { runPlan } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const loadedGuards = loadGuards(join(ROOT, "kb/guards"));
if (!loadedGuards.ok) throw new Error(loadedGuards.issues.join("\n"));
const guards = loadedGuards.guards;

const APP = "https://app.test";
const VIEWPORT = { width: 1000, height: 700 };
const ENVIRONMENT = { browser: "chromium", userAgent: "test", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body><main><p>Hello</p><button type="button">Save</button></main></body></html>`;

let browser: Browser;
beforeAll(async () => (browser = await chromium.launch()));
afterAll(async () => browser?.close());

async function open() {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: PAGE }));
  await page.goto(`${APP}/`);
  return { page, close: () => context.close() };
}

/** Runs the probe in one flow, then a view-facts step in a second flow, which must still complete. */
async function runProbe(probe: ProbeName, risk: RiskClass, target?: TargetRef) {
  const flows: PlanFlow[] = [
    { id: "wave2", scenario: "initial-state", goal: `run ${probe}`, dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps: [{ id: "s1", intent: `run ${probe}`, action: { type: "probe", probe }, risk, pre: [], post: [], settleBudgetMs: 500, expect: [], ...(target ? { target } : {}) }] },
    { id: "facts", scenario: "initial-state", goal: "read the view", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps: [{ id: "s1", intent: "read the view", action: { type: "probe", probe: "view-facts" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] }] },
  ];
  const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_wave2_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-30T00:00:00Z", flows };
  const validation = validatePlan(candidate, rules);
  if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
  const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2026-12-30T00:00:00Z", fingerprint: [] };
  const run = await runPlan(validation.value, approval, { runId: "run_wave2_test", open, evidence: new MemoryEvidenceStore("run_wave2_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
  expect(run.flows.map((flow) => [flow.flowId, flow.status])).toEqual([["wave2", "test_failure"], ["facts", "completed"]]);
  expect(run.testFailures.map((failure) => [failure.flowId, failure.reason])).toEqual([["wave2", "environment_error"]]);
  expect(run.testFailures[0]!.detail).toBe(`the initial-state flow stopped: the ${probe} probe is not built yet`);
  expect(run.observations.map((observation) => observation.context.flowId)).toEqual(["facts"]);
}

describe("an unbuilt wave 2 probe", () => {
  // Built (decision #195): the step watches the view for 5.5 s and records one motion-watch probe.
  it("motion-watch (card 5, built) completes its flow with one motion-watch observation", { timeout: 30_000 }, async () => {
    const steps: PlanFlow["steps"] = [{ id: "s1", intent: "watch the view", action: { type: "probe", probe: "motion-watch" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] }];
    const flows: PlanFlow[] = [{ id: "motion", scenario: "initial-state", goal: "watch the view", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps }];
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_motion_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-31T00:00:00Z", flows };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2026-12-31T00:00:00Z", fingerprint: [] };
    const run = await runPlan(validation.value, approval, { runId: "run_motion_test", open, evidence: new MemoryEvidenceStore("run_motion_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(run.flows.map((flow) => [flow.flowId, flow.status])).toEqual([["motion", "completed"]]);
    expect(run.testFailures).toEqual([]);
    expect(run.observations.map((observation) => observation.browser.probes.map((probe) => probe.kind))).toEqual([["motion-watch"]]);
  });

  it("character-keys (card 6, decision #197) runs in a page of its own from the opener and gives its result", { timeout: 60_000 }, async () => {
    const flow: PlanFlow = { id: "keys", scenario: "initial-state", goal: "press character keys", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps: [{ id: "s1", intent: "press character keys", action: { type: "probe", probe: "character-keys" }, risk: "submit", pre: [], post: [], settleBudgetMs: 500, expect: [] }] };
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_keys_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-31T00:00:00Z", flows: [flow] };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2026-12-31T00:00:00Z", fingerprint: [] };
    let opened = 0;
    const counted = async () => { opened += 1; return open(); };
    const run = await runPlan(validation.value, approval, { runId: "run_keys_test", open: counted, evidence: new MemoryEvidenceStore("run_keys_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(run.testFailures).toEqual([]);
    expect(run.flows.map((entry) => [entry.flowId, entry.status])).toEqual([["keys", "completed"]]);
    // The flow's own page, and the probe's fresh one.
    expect(opened).toBe(2);
    const probes = run.observations.flatMap((observation) => observation.browser.probes);
    expect(probes).toEqual([expect.objectContaining({ kind: "character-keys", stopped: "done", shortcuts: [], unconfirmed: [], notPressed: [] })]);
  });

  // Built (decision #196): the step presses the controls inside its target, never one the guards tag as deleting.
  it("pointer-cancel (card 7, built) completes its flow, and leaves the control tagged as deleting unpressed", async () => {
    const body = `<main aria-label="Account"><p>Hello</p><button type="button">Save</button><button type="button" onmousedown="sessionStorage.setItem('pressed', '1')">Delete account</button></main>`;
    const html = PAGE.replace(/<main>.*<\/main>/, body);
    let pages: Page[] = [];
    const openOwn = async () => {
      const context = await browser.newContext({ viewport: VIEWPORT });
      const page = await context.newPage();
      pages.push(page);
      await page.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: html }));
      await page.goto(`${APP}/`);
      return { page, close: async () => {} };
    };
    const steps: PlanFlow["steps"] = [{ id: "s1", intent: "press and move off", action: { type: "probe", probe: "pointer-cancel" }, risk: "submit", target: { role: "main", name: "Account" }, pre: [], post: [], settleBudgetMs: 500, expect: [] }];
    const flows: PlanFlow[] = [{ id: "pointer", scenario: "initial-state", goal: "press and move off", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps }];
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_pointer_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-31T00:00:00Z", flows };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2026-12-31T00:00:00Z", fingerprint: [] };
    try {
      const run = await runPlan(validation.value, approval, { runId: "run_pointer_test", open: openOwn, evidence: new MemoryEvidenceStore("run_pointer_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
      expect(run.testFailures).toEqual([]);
      expect(run.flows.map((flow) => [flow.flowId, flow.status])).toEqual([["pointer", "completed"]]);
      expect(run.testFailures).toEqual([]);
      const [probe] = run.observations[0]!.browser.probes;
      expect(probe).toMatchObject({ kind: "pointer-cancel", targets: [{ name: "Save", onPress: [], afterRelease: [] }], skipped: [{ name: "Delete account", reason: "consequence" }] });
      expect(await pages[0]!.evaluate(() => sessionStorage.getItem("pressed"))).toBeNull();
    } finally {
      await Promise.all(pages.map((page) => page.context().close()));
      pages = [];
    }
  });

  // Built by card 8 (#198; its tests: capture/test/device-motion.browser.test.ts): the flow completes.
  it("device-motion (card 8, built) completes its flow and records that nothing listens for motion", async () => {
    const flow: PlanFlow = { id: "motion", scenario: "initial-state", goal: "run device-motion", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps: [{ id: "s1", intent: "run device-motion", action: { type: "probe", probe: "device-motion" }, risk: "submit", pre: [], post: [], settleBudgetMs: 500, expect: [] }] };
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_motion_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2026-12-30T00:00:00Z", flows: [flow] };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2026-12-30T00:00:00Z", fingerprint: [] };
    const run = await runPlan(validation.value, approval, { runId: "run_motion_test", open, evidence: new MemoryEvidenceStore("run_motion_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(run.flows.map((entry) => [entry.flowId, entry.status])).toEqual([["motion", "completed"]]);
    expect(run.observations.flatMap((observation) => observation.browser.probes)).toEqual([{ kind: "device-motion", listeners: { devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 }, frameMotion: { frames: 0, read: 0, motion: { devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 } }, outcome: "no-listener", sensorsUsed: [], evidence: [] }]);
  });

  // Decision #275: on a page with no audio or video the step plays nothing and runs no program.
  it("speech-check completes its flow with one speech observation and no element on a page with no media", async () => {
    const steps: PlanFlow["steps"] = [{ id: "s1", intent: "look for speech", action: { type: "probe", probe: "speech-check" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] }];
    const flows: PlanFlow[] = [{ id: "speech", scenario: "initial-state", goal: "look for speech", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps }];
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_speech_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2027-01-01T00:00:00Z", flows };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2027-01-01T00:00:00Z", fingerprint: [] };
    const run = await runPlan(validation.value, approval, { runId: "run_speech_test", open, evidence: new MemoryEvidenceStore("run_speech_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(run.testFailures).toEqual([]);
    expect(run.flows.map((entry) => [entry.flowId, entry.status])).toEqual([["speech", "completed"]]);
    expect(run.observations.flatMap((observation) => observation.browser.probes)).toEqual([{ kind: "speech", elements: [], evidence: [] }]);
  });

  // Decision #285: after a speech-check step, the media-frames step reads the view and, with no video, samples nothing.
  it("media-frames completes its flow after speech-check with one media-frames observation and no element on a page with no media", async () => {
    const steps: PlanFlow["steps"] = [
      { id: "s1", intent: "look for speech", action: { type: "probe", probe: "speech-check" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] },
      { id: "s2", intent: "take frames of the video", action: { type: "probe", probe: "media-frames" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] },
    ];
    const flows: PlanFlow[] = [{ id: "frames", scenario: "initial-state", goal: "take frames of the video", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps }];
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_frames_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2027-01-01T00:00:00Z", flows };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2027-01-01T00:00:00Z", fingerprint: [] };
    const run = await runPlan(validation.value, approval, { runId: "run_frames_test", open, evidence: new MemoryEvidenceStore("run_frames_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    expect(run.testFailures).toEqual([]);
    expect(run.flows.map((entry) => [entry.flowId, entry.status])).toEqual([["frames", "completed"]]);
    expect(run.observations.flatMap((observation) => observation.browser.probes)).toEqual([{ kind: "speech", elements: [], evidence: [] }, { kind: "media-frames", elements: [], evidence: [] }]);
  });
});
