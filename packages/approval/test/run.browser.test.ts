// The run command end to end on a loopback benchmark page (served by the benchmark's fixture server,
// read only): plan, approve every flow, run. The pattern entries are the test's own (helpers.ts);
// the model pass is off, so the run is the same each time and calls no model.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { defaultGuards, modelPortFromEnv } from "@ally-ai/judgment";
import { loadGuards, loadSeverity } from "@ally-ai/kb";
import { ledgerInputFrom, reportSchema } from "@ally-ai/reporting";
import { planHash, type Plan } from "@ally-ai/shared";
import { approve, APPROVED_PLAN_FILE } from "../src/approve.ts";
import { planView } from "../src/plan.ts";
import { HTML_FILE, REPORT_FILE, runApproved, runIdFor } from "../src/run.ts";
import { PATTERNS, ROOT, RULES, tempDir } from "./helpers.ts";

let browser: Browser;
let fixtures: FixtureServer;
beforeAll(async () => {
  browser = await chromium.launch();
  fixtures = await startFixtureServer(join(ROOT, "fixtures"));
});
afterAll(async () => {
  await browser?.close();
  await fixtures?.close();
});

describe("run on a loopback fixture page", () => {
  it("runs the approved plan, judges it and writes a report with the ledger", async () => {
    const dir = join(tempDir(), "run");
    const planned = await planView({ url: fixtures.pageUrl("fx-01"), out: dir, patterns: PATTERNS, rules: RULES, browser });
    expect(planned.ok && planned.proposal.discovery.kind).toBe("plan");
    const flows = planned.ok && planned.proposal.discovery.kind === "plan" ? planned.proposal.discovery.plan.flows.map((flow) => flow.id) : [];
    const answers = join(tempDir(), "answers.json");
    writeFileSync(answers, JSON.stringify({ match: "yes", flows }));
    expect(approve({ dir, answers, rules: RULES }).kind).toBe("approved");

    const guards = loadGuards(join(ROOT, "kb", "guards"));
    const severity = loadSeverity(join(ROOT, "kb", "severity"), RULES);
    if (!guards.ok || !severity.ok) throw new Error("kb/guards or kb/severity doesn't load");
    const ledger = ledgerInputFrom(join(ROOT, "kb", "criteria"), RULES);
    const model = modelPortFromEnv(defaultGuards().model, { ALLY_JUDGMENT_MODEL: "off" });
    const result = await runApproved({ dir, rules: RULES, guards: guards.guards, severity: severity.map, ledger, browser, model });
    expect(result.kind).toBe("ran");
    if (result.kind !== "ran") return;

    // Every approved flow ran (or ended in a test failure), and nothing was voided as a changed site.
    expect(result.run.flows.map((flow) => flow.flowId).sort()).toEqual([...flows].sort());
    expect(result.run.flows.some((flow) => flow.status === "completed")).toBe(true);
    expect(result.run.testFailures.filter((failure) => failure.reason === "site_changed")).toEqual([]);

    const report = reportSchema.parse(JSON.parse(readFileSync(join(dir, REPORT_FILE), "utf8")));
    expect(report.runId).toBe(runIdFor(dir));
    expect(report.state).not.toBe("no_results");
    // The plan the report lists is the approved one, by its hash.
    const approved = JSON.parse(readFileSync(join(dir, APPROVED_PLAN_FILE), "utf8")) as Plan;
    expect(report.run.plans).toEqual([{ fixture: "view", plan: { status: "recorded", value: expect.objectContaining({ planHash: planHash(approved).slice(0, 12), approval: expect.objectContaining({ kind: "customer" }) }) } }]);
    // The ledger lists every criterion, and the run tested some of them, at its window size.
    expect(report.ledger?.rows.map((row) => row.id)).toEqual(ledger.statuses.map((row) => row.criterion.id));
    expect(report.ledger!.rows.some((row) => row.testedIn !== undefined)).toBe(true);
    expect(report.findings.length + report.inconclusive.length).toBeGreaterThan(0);
    expect(readFileSync(join(dir, HTML_FILE), "utf8")).toContain("Criteria ledger");
  });
});
