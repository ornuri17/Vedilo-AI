// The opt-in model passes on inline pages, with a stub provider in place of the claude CLI: off by
// default (nothing asked, the two rules not tested), on with model: "claude-code" (both rules run and
// give normal findings), a failed call that is not_tested and never a finding, answers kept under the
// report folder and scrubbed, and the guard's call cap held across the calls of one test. Nothing
// here calls a model. The pages are written for these tests, not copied from fixtures.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { defaultGuards, type ModelProvider, type ModelUsage, type ProviderResult } from "@vedilo/judgment";
import type { Report } from "@vedilo/reporting";
import { audit, auditStep, CASSETTE_FOLDER, createSession, folderName, knowledge, modelFailedReason, NEED_REASONS, type AuditResult } from "../src/index.ts";

const ORIGIN = "https://audit-model.test";
const DESCRIPTIVE = "rule.labels.descriptive";
const SUGGESTION = "rule.forms.error-suggestion";
const REPO_CASSETTES = resolve(import.meta.dirname, "../../judgment/cassettes");
const USAGE: ModelUsage = { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0, cacheCreationTokens: 0, costUsd: 0.02 };

const filesIn = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? filesIn(join(dir, name)) : [join(dir, name)])) : []);

let browser: Browser;
let root: string;
let repoCassettes: string[];
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "vedilo-audit-model-"));
  repoCassettes = filesIn(REPO_CASSETTES);
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
  // No audit call writes into the repo's own cassettes.
  expect(filesIn(REPO_CASSETTES)).toEqual(repoCassettes);
});

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;

async function openPage(body: string, path = "/"): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
  await page.goto(`${ORIGIN}${path}`);
  return page;
}

interface Item {
  id: string;
  name?: string;
  errorText?: string[];
}

/** The items of the prompt's data block. */
function itemsOf(prompt: string): Item[] {
  const data = prompt.slice(prompt.indexOf("<data>") + "<data>".length, prompt.indexOf("</data>"));
  return (JSON.parse(data) as { items: Item[] }).items;
}

/**
 * Stands in for the claude CLI and remembers every prompt. It says does_not_meet for a name of
 * "Click here" or an error text of "Invalid input", and meets for everything else.
 */
function stubProvider(): ModelProvider & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    modelId: "claude-opus-5-5",
    prompts,
    complete(prompt): ProviderResult {
      prompts.push(prompt);
      const answers = itemsOf(prompt).map((item) => {
        const vague = item.name === "Click here" || (item.errorText ?? []).includes("Invalid input");
        return { id: item.id, verdict: vague ? "does_not_meet" : "meets", reason: vague ? "it gives no purpose or correction" : "it says what to do" };
      });
      return { ok: true, raw: JSON.stringify({ answers }), usage: USAGE };
    },
  };
}

/** A provider whose every call fails, as `claude -p` does when it isn't logged in. */
function failingProvider(): ModelProvider & { calls: number } {
  const provider = {
    modelId: "claude-opus-5-5",
    calls: 0,
    complete(): ProviderResult {
      provider.calls += 1;
      return { ok: false, kind: "provider_failed", message: "claude exited with status 1: claude reported an error: Not logged in · Please run /login" };
    },
  };
  return provider;
}

const LINKS = `<main><h1>Plans and pricing</h1><p>Compare the plans.</p><a href="#plans">Click here</a> <a href="#faq">Read the pricing questions</a><h2 id="plans">Plans</h2><h2 id="faq">Questions</h2></main>`;

// A form whose submit shows error text below each empty field and marks it invalid.
const ERROR_FORM = `
  <main>
    <h1>Create your account</h1>
    <form id="f" novalidate>
      <label for="full">Full name</label><input id="full" required><p id="full-error" hidden></p>
      <label for="mail">Work email</label><input id="mail" type="email" required><p id="mail-error" hidden></p>
      <button id="go">Create account</button>
    </form>
  </main>
  <script>
    const $ = (id) => document.getElementById(id);
    $("f").addEventListener("submit", (event) => {
      event.preventDefault();
      for (const [id, text] of [["full", "Invalid input"], ["mail", "Enter an email address that includes an @"]]) {
        $(id + "-error").textContent = text; $(id + "-error").hidden = false; $(id).setAttribute("aria-invalid", "true");
      }
    });
  </script>`;

const outcomes = (result: AuditResult, ruleId: string) => result.coverage.filter((entry) => entry.ruleId === ruleId).map((entry) => entry.outcome);
const reasonFor = (result: AuditResult, ruleId: string) => result.notTested.find((entry) => entry.ruleId === ruleId)?.reason;
const readJson = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;

describe("model passes off (the default)", () => {
  it("asks nothing: the port is never made, the two rules are not tested with the existing reason, and the folder has no cassettes", async () => {
    const provider = stubProvider();
    const folder = join(root, "off");
    const session = createSession({ folder, modelProvider: provider });
    const portSpy = vi.spyOn(session, "modelPort");
    const page = await openPage(`${LINKS}${ERROR_FORM}`);
    const view = await audit(page, { session });
    const step = await auditStep(page, () => page.locator("#go").click(), { session });
    await page.context().close();

    expect(portSpy).not.toHaveBeenCalled();
    expect(provider.prompts).toEqual([]);
    expect(session.modelCost()).toBeUndefined();
    for (const result of [view, step]) {
      expect(result.state, result.message).not.toBe("test_failure");
      expect(reasonFor(result, DESCRIPTIVE)).toBe(NEED_REASONS.model);
      expect(result.findings.filter((finding) => finding.rule.id === DESCRIPTIVE || finding.rule.id === SUGGESTION)).toEqual([]);
    }
    expect(reasonFor(view, SUGGESTION)).toBe(NEED_REASONS.step);
    expect(reasonFor(step, SUGGESTION)).toBe(NEED_REASONS.model);
    expect(NEED_REASONS.model).toContain('model: "claude-code"');
    expect(existsSync(join(folder, CASSETTE_FOLDER))).toBe(false);
    expect(readJson<{ cost?: unknown }>(join(folder, "run-meta.json")).cost).toBeUndefined();
  });

  it("refuses a model it doesn't know, before anything is recorded", async () => {
    const session = createSession();
    const page = await openPage(LINKS);
    await expect(audit(page, { session, model: "claude" as never })).rejects.toThrow(/model must be "claude-code"/);
    await page.context().close();
    expect(session.calls).toBe(0);
  });
});

describe('model: "claude-code"', () => {
  it("runs 2.4.6 on the view: a vague link name is a suspected finding with rule id, version and evidence, kept under the report folder", async () => {
    const provider = stubProvider();
    const folder = join(root, "on-view");
    const session = createSession({ folder, modelProvider: provider });
    const page = await openPage(LINKS);
    const result = await audit(page, { session, model: "claude-code" });
    await page.context().close();

    expect(result.state, result.message).toBe("failures_found");
    expect(provider.prompts).toHaveLength(1);
    expect(reasonFor(result, DESCRIPTIVE)).toBeUndefined();
    const findings = result.findings.filter((finding) => finding.rule.id === DESCRIPTIVE);
    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding!.rule).toEqual({ id: DESCRIPTIVE, version: knowledge().rules.latest(DESCRIPTIVE)!.version });
    expect(finding!.verdict).toBe("suspected_failure");
    expect(finding!.element?.name).toBe("Click here");
    expect(finding!.evidence.length).toBeGreaterThan(0);
    expect(outcomes(result, DESCRIPTIVE)).toEqual(["suspected_failure"]);

    // The answer is kept in the team's folder, and the run's cost is in run-meta.json and report.json.
    const cassettes = filesIn(join(folder, CASSETTE_FOLDER));
    expect(cassettes.map((file) => relative(join(folder, CASSETTE_FOLDER), file).split("/")[0])).toEqual([DESCRIPTIVE]);
    const cost = { usd: USAGE.costUsd, modelCalls: 1, inputTokens: USAGE.inputTokens, outputTokens: USAGE.outputTokens };
    expect(readJson<{ cost?: unknown }>(join(folder, "run-meta.json")).cost).toEqual(cost);
    expect(readJson<Report>(join(folder, "report.json")).summary.cost).toEqual({ status: "recorded", value: cost });
  });

  it("runs 3.3.3 on a step: error text with no correction is suspected, one that gives a correction passes", async () => {
    const provider = stubProvider();
    const session = createSession({ modelProvider: provider });
    const page = await openPage(ERROR_FORM);
    const result = await auditStep(page, () => page.locator("#go").click(), { session, model: "claude-code" });
    await page.context().close();

    expect(result.state, result.message).toBe("failures_found");
    expect(reasonFor(result, SUGGESTION)).toBeUndefined();
    const findings = result.findings.filter((finding) => finding.rule.id === SUGGESTION);
    expect(findings.map((finding) => [finding.element?.name, finding.verdict])).toEqual([["Full name", "suspected_failure"]]);
    expect(findings[0]!.rule.version).toBe(knowledge().rules.latest(SUGGESTION)!.version);
    expect(findings[0]!.evidence.length).toBeGreaterThan(0);
    // 2.4.6 runs on the view after the step too: one call per rule.
    expect(provider.prompts).toHaveLength(2);
    expect(session.modelCost()).toMatchObject({ modelCalls: 2 });
  });

  it("a failed call leaves the rule not_tested with the port's plain reason, never a finding", async () => {
    const provider = failingProvider();
    const folder = join(root, "failed");
    const session = createSession({ folder, modelProvider: provider });
    const page = await openPage(LINKS);
    const result = await audit(page, { session, model: "claude-code" });
    await page.context().close();

    expect(provider.calls).toBe(1);
    expect(result.findings.filter((finding) => finding.rule.id === DESCRIPTIVE)).toEqual([]);
    expect(outcomes(result, DESCRIPTIVE)).toEqual(["not_tested"]);
    const reason = reasonFor(result, DESCRIPTIVE)!;
    expect(reason).toBe(modelFailedReason({ kind: "provider_failed", message: "claude exited with status 1: claude reported an error: Not logged in · Please run /login" }));
    expect(reason).toMatch(/^the model pass gave no answer \(provider_failed\): .*Not logged in.*logged in on this machine/);
    // The other rules ran as usual, and nothing was kept for an answer that never came.
    expect(outcomes(result, "rule.controls.accessible-name")).not.toContain("not_tested");
    expect(existsSync(join(folder, CASSETTE_FOLDER))).toBe(false);
    const results = readJson<{ fixtures: { coverage: { ruleId: string; outcome: string; reason?: string }[] }[] }>(join(folder, "results.json"));
    expect(results.fixtures[0]!.coverage.filter((entry) => entry.ruleId === DESCRIPTIVE)).toEqual([expect.objectContaining({ outcome: "not_tested", reason })]);
  });

  it("holds guard.model-budget's call cap across the audit calls of one test", async () => {
    const maxCalls = defaultGuards().model.perRun.maxCalls;
    const provider = stubProvider();
    const session = createSession({ modelProvider: provider });
    const page = await openPage(LINKS);
    const results: AuditResult[] = [];
    for (let call = 0; call <= maxCalls; call += 1) results.push(await audit(page, { session, model: "claude-code" }));
    await page.context().close();

    // The same view asks the same question: the first call is live, the rest replay the run's own
    // answer, and every one counts against the cap of the run, not of the call.
    expect(provider.prompts).toHaveLength(1);
    expect(session.modelPort().ledger()).toMatchObject({ calls: maxCalls, live: 1, replayed: maxCalls - 1 });
    for (const result of results.slice(0, maxCalls)) expect(outcomes(result, DESCRIPTIVE)).toEqual(["suspected_failure"]);
    const last = results.at(-1)!;
    expect(last.findings.filter((finding) => finding.rule.id === DESCRIPTIVE)).toEqual([]);
    expect(reasonFor(last, DESCRIPTIVE)).toMatch(new RegExp(`^the model pass gave no answer \\(call_cap\\): the cap of ${maxCalls} model calls per run is reached`));
    // A replayed answer costs nothing more.
    expect(session.modelCost()).toEqual({ usd: USAGE.costUsd, modelCalls: 1, inputTokens: USAGE.inputTokens, outputTokens: USAGE.outputTokens });
  });

  it("a new run of the test clears the previous run's answers", async () => {
    const folder = join(root, "rerun");
    const first = createSession({ folder, modelProvider: stubProvider() });
    const page = await openPage(LINKS);
    await audit(page, { session: first, model: "claude-code" });
    expect(filesIn(join(folder, CASSETTE_FOLDER))).toHaveLength(1);
    const second = stubProvider();
    await audit(page, { session: createSession({ folder, modelProvider: second }) });
    await page.context().close();
    expect(existsSync(join(folder, CASSETTE_FOLDER))).toBe(false);
    expect(second.prompts).toEqual([]);
  });
});

describe("nothing secret reaches the model or the folder", () => {
  const PASSWORD = "Hunter2-Secret-Pass";
  const URL_TOKEN = "abcSecretTok99";
  const LONG_TOKEN = "f7".repeat(20); // made up, built at run time
  const EMAIL = "jordan.doe@example.org";
  const TYPED_EMAIL = "sam.lee@example.net";
  const CODE = "482913";
  const TYPED_CODE = "731842";
  const SECRETS = [PASSWORD, URL_TOKEN, LONG_TOKEN, EMAIL, TYPED_EMAIL, CODE, TYPED_CODE];

  it("a typed password, a token in the URL, an email and a one-time code appear in no request, no cassette and no file", async () => {
    // The email, the code and the short token are in names the model pass asks about.
    const body = `<main><h1>Check your inbox at ${EMAIL}</h1><h2>Your code is ${CODE}</h2>
      <form><label for="pw">Password</label><input id="pw" type="password">
      <label for="otp">Code</label><input id="otp" autocomplete="one-time-code">
      <input id="em" type="email" aria-label="Email">
      <a href="${ORIGIN}/next?token=${URL_TOKEN}">Resume with ?token=${URL_TOKEN}</a></form></main>`;
    const page = await openPage(body, `/verify?token=${URL_TOKEN}&session=${LONG_TOKEN}`);
    await page.fill("#pw", PASSWORD);
    await page.fill("#otp", TYPED_CODE);
    await page.fill("#em", TYPED_EMAIL);
    expect(await page.inputValue("#pw")).toBe(PASSWORD);
    const provider = stubProvider();
    const folder = join(root, folderName({ name: "model scrubbing" }));
    const result = await audit(page, { session: createSession({ folder, modelProvider: provider }), model: "claude-code" });
    await page.context().close();
    expect(result.state, result.message).not.toBe("test_failure");

    // The model was asked about those names, so the scrub is what kept the secrets out.
    expect(provider.prompts).toHaveLength(1);
    const prompt = provider.prompts[0]!;
    expect(prompt).toContain("[email]");
    expect(prompt).toContain("[code]");
    expect(prompt).toContain("token=[removed]");
    for (const secret of SECRETS) expect(prompt.includes(secret), `${secret} in the request`).toBe(false);

    const files = filesIn(folder);
    expect(files.map((file) => relative(folder, file).split("/")[0])).toEqual(expect.arrayContaining(["report.json", "results.json", "run-meta.json", "evidence", CASSETTE_FOLDER]));
    expect(files.filter((file) => relative(folder, file).startsWith(`${CASSETTE_FOLDER}/`))).toHaveLength(1);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const secret of SECRETS) expect(text.includes(secret), `${secret} in ${relative(folder, file)}`).toBe(false);
    }
  });
});
