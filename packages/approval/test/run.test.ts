// The run command's refusals and its report for a view with no plan. None of these launches a
// browser: `launch` records each call and fails, so a test sees whether a browser would have started.
// The pattern entries are the test's own (helpers.ts); the rules, guards, severity map and criteria
// list are the repo's.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { describe, expect, it } from "vitest";
import { loadGuards, loadSeverity } from "@ally-ai/kb";
import { ledgerInputFrom, reportSchema, type Report } from "@ally-ai/reporting";
import { approve, APPROVAL_FILE, APPROVED_PLAN_FILE } from "../src/approve.ts";
import { main, type Knowledge } from "../src/cli.ts";
import { PROPOSAL_FILE, proposalFor } from "../src/plan.ts";
import { HTML_FILE, NO_FLOW_RAN, REPORT_FILE, RESULTS_FILE, RUN_META_FILE, runApproved, runIdFor, UNCLASSIFIED, type RunKnowledge, type RunOptions } from "../src/run.ts";
import { NOT_A_FORM_VIEW, PATTERNS, ROOT, RULES, SIGN_UP_VIEW, tempDir } from "./helpers.ts";

const guards = loadGuards(join(ROOT, "kb", "guards"));
const severity = loadSeverity(join(ROOT, "kb", "severity"), RULES);
if (!guards.ok || !severity.ok) throw new Error("kb/guards or kb/severity doesn't load");
const KNOWLEDGE: RunKnowledge = { rules: RULES, guards: guards.guards, severity: severity.map, ledger: ledgerInputFrom(join(ROOT, "kb", "criteria"), RULES) };

/** A launch that records the call and fails, so nothing runs past it. */
function launchSpy() {
  const calls: number[] = [];
  const launch = async (): Promise<Browser> => {
    calls.push(1);
    throw new Error("a browser was launched");
  };
  return { calls, launch };
}

const runOptions = (dir: string, launch: RunOptions["launch"]): RunOptions => ({ dir, ...KNOWLEDGE, launch });

/** A run folder as `plan` and `approve` leave it for the sign-up view: the proposal, approved-plan.json and approval.json. */
function approvedFolder(): string {
  const dir = tempDir();
  const proposal = proposalFor(SIGN_UP_VIEW, [], { patterns: PATTERNS, rules: RULES });
  if (proposal.discovery.kind !== "plan") throw new Error("the sign-up view should get a plan");
  writeFileSync(join(dir, PROPOSAL_FILE), JSON.stringify(proposal));
  const answers = join(tempDir(), "answers.json");
  writeFileSync(answers, JSON.stringify({ match: "yes", flows: proposal.discovery.plan.flows.map((flow) => flow.id) }));
  expect(approve({ dir, answers, rules: RULES }).kind).toBe("approved");
  return dir;
}

function unclassifiedFolder(): string {
  const dir = tempDir();
  const proposal = proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES });
  expect(proposal.discovery.kind).toBe("question");
  writeFileSync(join(dir, PROPOSAL_FILE), JSON.stringify(proposal));
  return dir;
}

const readReport = (dir: string) => reportSchema.parse(JSON.parse(readFileSync(join(dir, REPORT_FILE), "utf8"))) as Report;

describe("run refuses a plan that isn't the approved one", () => {
  it("passes an unedited approved plan on to the browser", async () => {
    const { calls, launch } = launchSpy();
    const result = await runApproved(runOptions(approvedFolder(), launch));
    expect(calls).toHaveLength(1);
    expect(result).toEqual({ kind: "refused", reason: "the browser couldn't be launched: a browser was launched" });
  });

  it("refuses when one byte of approved-plan.json is edited, and launches no browser", async () => {
    const dir = approvedFolder();
    const file = join(dir, APPROVED_PLAN_FILE);
    const bytes = readFileSync(file);
    const at = bytes.indexOf("Goal for initial-state");
    expect(at).toBeGreaterThan(0);
    bytes[at] = "g".charCodeAt(0); // "Goal" becomes "goal": one byte
    writeFileSync(file, bytes);
    const before = readdirSync(dir).sort();

    const { calls, launch } = launchSpy();
    const result = await runApproved(runOptions(dir, launch));
    expect(result).toEqual({ kind: "refused", reason: expect.stringMatching(/approved-plan\.json doesn't match the plan hash in approval\.json .*changed after approval and isn't run/) });
    expect(calls).toEqual([]);
    expect(readdirSync(dir).sort()).toEqual(before);
  });

  it("refuses a folder with no approval, and an approval that isn't a person's", async () => {
    const unapproved = tempDir();
    writeFileSync(join(unapproved, PROPOSAL_FILE), JSON.stringify(proposalFor(SIGN_UP_VIEW, [], { patterns: PATTERNS, rules: RULES })));
    const { calls, launch } = launchSpy();
    expect(await runApproved(runOptions(unapproved, launch))).toEqual({ kind: "refused", reason: expect.stringMatching(/approved-plan\.json and approval\.json are missing .*run `approve` first/) });

    const fixtureKind = approvedFolder();
    const approval = JSON.parse(readFileSync(join(fixtureKind, APPROVAL_FILE), "utf8"));
    writeFileSync(join(fixtureKind, APPROVAL_FILE), JSON.stringify({ ...approval, kind: "fixture" }));
    expect(await runApproved(runOptions(fixtureKind, launch))).toEqual({ kind: "refused", reason: expect.stringMatching(/is a fixture approval, not a person's/) });
    expect(calls).toEqual([]);
  });

  it("refuses a folder without a proposal, and one that was already run", async () => {
    const { calls, launch } = launchSpy();
    expect(await runApproved(runOptions(tempDir(), launch))).toEqual({ kind: "refused", reason: expect.stringMatching(/proposal\.json can't be read/) });
    const dir = unclassifiedFolder();
    expect((await runApproved(runOptions(dir, launch))).kind).toBe("not-tested");
    const report = readFileSync(join(dir, REPORT_FILE), "utf8");
    expect(await runApproved(runOptions(dir, launch))).toEqual({ kind: "refused", reason: expect.stringMatching(/already exist in .*a run is never overwritten/) });
    expect(readFileSync(join(dir, REPORT_FILE), "utf8")).toBe(report);
    expect(calls).toEqual([]);
  });
});

describe("run on a view that could not be classified", () => {
  it("writes the not tested ledger and no findings, with no browser", async () => {
    const dir = unclassifiedFolder();
    const { calls, launch } = launchSpy();
    const result = await runApproved(runOptions(dir, launch));
    expect(result).toMatchObject({ kind: "not-tested", reason: UNCLASSIFIED });
    expect(calls).toEqual([]);
    for (const file of [RESULTS_FILE, RUN_META_FILE, REPORT_FILE, HTML_FILE]) expect(existsSync(join(dir, file))).toBe(true);

    const report = readReport(dir);
    expect(report.findings).toEqual([]);
    expect(report.inconclusive).toEqual([]);
    expect(report.state).toBe("no_results");
    expect(report.stateMessage).toBe(`Nothing was tested: ${UNCLASSIFIED}, so there was no plan to run. This is not a pass; a person checks the view.`);
    expect(report.summary.flowsTotal).toBe(0);
    expect(report.runId).toBe(runIdFor(dir));

    // Every criterion is listed, and every one a rule covers reads not tested, for that reason.
    const ledger = report.ledger!;
    const statuses = new Map(KNOWLEDGE.ledger.statuses.map((row) => [row.criterion.id, row.status]));
    expect(ledger.rows.map((row) => row.id)).toEqual([...statuses.keys()]);
    expect(ledger.counts.settled).toBe(0);
    expect(ledger.counts["flagged only"]).toBe(0);
    const ruled = ledger.rows.filter((row) => statuses.get(row.id) === "settled" || statuses.get(row.id) === "flagged only");
    expect(ruled.length).toBeGreaterThan(0);
    expect(ledger.counts["not tested in this run"]).toBe(ruled.length);
    for (const row of ruled) {
      expect(row).toMatchObject({ status: "not tested in this run", reason: `Not tested in this run: ${UNCLASSIFIED}.` });
      expect(row).not.toHaveProperty("testedIn");
    }
    // A criterion with no rule keeps the list's status: no run tests it either way.
    for (const row of ledger.rows.filter((item) => !ruled.includes(item))) expect(row.status).toBe(statuses.get(row.id));
    // The per-rule coverage table says the same, rule by rule.
    expect(report.coverage.filter((row) => row.ruleId !== null).every((row) => row.notTested && row.reasons?.includes(UNCLASSIFIED))).toBe(true);
    const results = JSON.parse(readFileSync(join(dir, RESULTS_FILE), "utf8"));
    expect(results.fixtures[0].coverage.every((entry: { scenario: string; outcome: string }) => entry.scenario === NO_FLOW_RAN && entry.outcome === "not_tested")).toBe(true);

    const html = readFileSync(join(dir, HTML_FILE), "utf8");
    expect(html).toContain("Criteria ledger");
    expect(html).toContain(`Not tested in this run: ${UNCLASSIFIED}.`);
  });

  it("is exit 1 from npm run discover, with the report written", async () => {
    const dir = unclassifiedFolder();
    const lines: string[] = [];
    const output = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
    const knowledge = (): Knowledge => ({ rules: RULES, patterns: PATTERNS, limits: guards.guards.budgets.plan });
    expect(await main(["run", "--dir", dir], output, knowledge, () => KNOWLEDGE)).toBe(1);
    expect(lines.at(-1)).toBe(`Wrote ${join(dir, REPORT_FILE)} and ${HTML_FILE}: nothing was tested, since ${UNCLASSIFIED}.`);
    expect(await main(["run", "--dir", dir, "--answers", "a.json"], output, knowledge, () => KNOWLEDGE)).toBe(2);
  });
});
