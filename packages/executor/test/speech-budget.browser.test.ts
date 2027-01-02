// Decision 286-speech-flow-budget: the time a speech-check step waits for and runs the transcriber
// isn't counted against the flow's wall budget, so the media-frames step after it still runs when
// whisper-cli takes longer than the whole budget. Fake ffmpeg and whisper-cli (capture's test fakes)
// stand in for the programs, with a whisper-cli that sleeps; the wall budget is cut to a few seconds.

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryEvidenceStore } from "@vedilo/capture";
import { loadGuards, loadRules } from "@vedilo/kb";
import { planHash, validatePlan, type Plan, type PlanFlow } from "@vedilo/shared";
import { toneWav } from "../../capture/test/helpers.ts";
import { fakeTools, SPOKEN } from "../../capture/test/speech-fakes.ts";
import { runPlan } from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const rules = loadRules(join(ROOT, "kb/rules")).registry;
const loadedGuards = loadGuards(join(ROOT, "kb/guards"));
if (!loadedGuards.ok) throw new Error(loadedGuards.issues.join("\n"));
const WALL_MS = 6_000;
const WHISPER_S = 8;
const guards = { ...loadedGuards.guards, budgets: { ...loadedGuards.guards.budgets, perFlow: { ...loadedGuards.guards.budgets.perFlow, maxWallMs: WALL_MS } } };

const APP = "https://speech-budget.test";
const VIEWPORT = { width: 1000, height: 700 };
const ENVIRONMENT = { browser: "chromium", userAgent: "test", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Media</title></head><body><main><p>Listen:</p><audio controls src="/clip.wav"></audio></main></body></html>`;

const tools = fakeTools();
const saved = { PATH: process.env["PATH"], WHISPER_MODEL: process.env["WHISPER_MODEL"], VEDILO_SPEECH: process.env["VEDILO_SPEECH"] };
let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
  // The probe reads the programs from the process's env when the executor runs it.
  process.env["PATH"] = tools.env["PATH"];
  process.env["WHISPER_MODEL"] = tools.env["WHISPER_MODEL"];
  process.env["VEDILO_SPEECH"] = "live";
});
afterAll(async () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await browser?.close();
  tools.remove();
});

async function open() {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await page.route(`${APP}/**`, (route) => (route.request().url().includes(".wav") ? route.fulfill({ status: 200, contentType: "audio/wav", body: toneWav(3) }) : route.fulfill({ status: 200, contentType: "text/html", body: PAGE })));
  await page.goto(`${APP}/`);
  return { page, close: () => context.close() };
}

describe("the transcriber's time and the flow's wall budget", () => {
  it("doesn't count the transcriber, so the frames step runs after a whisper-cli slower than the whole budget, and the trace says so", { timeout: 60_000 }, async () => {
    tools.set({ tokens: SPOKEN, audioMs: 3000, sourceMs: 3000, maxVolumeDb: -8, whisperSleep: WHISPER_S });
    const steps: PlanFlow["steps"] = [
      { id: "s1", intent: "look for speech", action: { type: "probe", probe: "speech-check" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] },
      { id: "s2", intent: "take frames of the video", action: { type: "probe", probe: "media-frames" }, risk: "read", pre: [], post: [], settleBudgetMs: 500, expect: [] },
    ];
    const flows: PlanFlow[] = [{ id: "media", scenario: "initial-state", goal: "play the media", dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps }];
    const candidate: Plan = { format: "ally-ai.plan/v1", planId: "plan_speech_budget_test", target: { url: `${APP}/`, classification: "form", confidence: 1 }, source: "reference-planner", createdAt: "2027-01-02T00:00:00Z", flows };
    const validation = validatePlan(candidate, rules);
    if (!validation.ok) throw new Error(JSON.stringify(validation.issues));
    const approval = { planHash: planHash(candidate), kind: "fixture" as const, approvedBy: "test", approvedAt: "2027-01-02T00:00:00Z", fingerprint: [] };
    const started = Date.now();
    const run = await runPlan(validation.value, approval, { runId: "run_speech_budget_test", open, evidence: new MemoryEvidenceStore("run_speech_budget_test"), environment: ENVIRONMENT, guards, allowFixtureApprovals: true });
    // The flow took longer than its budget, all of it the transcriber's sleep and the browser's own few seconds.
    expect(Date.now() - started).toBeGreaterThan(WALL_MS);
    expect(run.testFailures).toEqual([]);
    expect(run.flows.map((entry) => [entry.flowId, entry.status])).toEqual([["media", "completed"]]);
    expect(run.observations.flatMap((observation) => observation.browser.probes.map((probe) => probe.kind))).toEqual(["speech", "media-frames"]);
    const speech = run.observations[0]!.browser.probes[0]!;
    expect(speech.kind === "speech" && speech.elements.map((element) => element.speech)).toEqual(["found"]);
    const [first, second] = run.traces;
    const offline = first!.reasoning.map((line) => /^(\d+\.\d) s of the step waited for or ran the transcriber, which the flow's wall budget doesn't count$/.exec(line)).find(Boolean);
    expect(Number(offline?.[1])).toBeGreaterThanOrEqual(WHISPER_S);
    expect(second!.guards.find((decision) => decision.guard === guards.budgets.id)).toMatchObject({ result: "pass" });
  });
});
