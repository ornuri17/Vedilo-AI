// The plan and approve commands end to end on loopback pages: a benchmark fixture page (served by the
// benchmark's fixture server, read only), and small pages written here for the question and the
// redirect. The pattern entries are the test's own (helpers.ts), not the seed entries.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { approvalMatches, validatePlan, type Plan, type PlanApproval } from "@ally-ai/shared";
import { approve, APPROVAL_FILE, APPROVED_PLAN_FILE } from "../src/approve.ts";
import { main, type Knowledge } from "../src/cli.ts";
import { planView, PROPOSAL_FILE, SCREENSHOT_FILE, SNAPSHOT_FILE, type Proposal } from "../src/plan.ts";
import { PATTERNS, ROOT, RULES, tempDir } from "./helpers.ts";

const PAGES: Record<string, { status?: number; headers?: Record<string, string>; body?: string }> = {
  "/about": { body: `<!doctype html><html lang="en"><head><title>About</title></head><body><main><h1>About us</h1><p>We make things.</p></main></body></html>` },
  "/away": { status: 302, headers: { location: "http://example.com/" } },
};

let browser: Browser;
let fixtures: FixtureServer;
let pages: Server;
let pagesOrigin: string;
beforeAll(async () => {
  browser = await chromium.launch();
  fixtures = await startFixtureServer(join(ROOT, "fixtures"));
  pages = createServer((request, response) => {
    const page = PAGES[new URL(request.url ?? "/", "http://pages").pathname];
    if (!page) return void response.writeHead(404).end();
    response.writeHead(page.status ?? 200, { "content-type": "text/html; charset=utf-8", ...page.headers }).end(page.body ?? "");
  });
  await new Promise<void>((resolve) => pages.listen(0, "127.0.0.1", resolve));
  pagesOrigin = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await browser?.close();
  await fixtures?.close();
  await new Promise<void>((resolve) => (pages ? pages.close(() => resolve()) : resolve()));
});

const options = (url: string, out: string) => ({ url, out, patterns: PATTERNS, rules: RULES, browser });

describe("plan and approve on a loopback fixture page", () => {
  it("writes a proposal, refuses a second run into the folder, and approves the plan", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(options(fixtures.pageUrl("fx-01"), out));
    expect(result.ok).toBe(true);
    expect(readdirSync(out).sort()).toEqual([PROPOSAL_FILE, SCREENSHOT_FILE, SNAPSHOT_FILE].sort());

    const proposal = JSON.parse(readFileSync(join(out, PROPOSAL_FILE), "utf8")) as Proposal;
    expect(proposal.discovery).toMatchObject({ kind: "plan", pattern: "pattern.forms.signup", plan: { source: "discovery", target: { url: fixtures.pageUrl("fx-01") } } });
    expect(Array.isArray(proposal.candidates)).toBe(true);
    expect(readFileSync(join(out, SCREENSHOT_FILE)).subarray(1, 4).toString()).toBe("PNG");

    const before = readFileSync(join(out, PROPOSAL_FILE), "utf8");
    const again = await planView(options(fixtures.pageUrl("fx-01"), out));
    expect(again).toEqual({ ok: false, reason: expect.stringMatching(/already exists, and a run folder is never overwritten/) });
    expect(readFileSync(join(out, PROPOSAL_FILE), "utf8")).toBe(before);

    const answers = join(tempDir(), "answers.json");
    const flows = proposal.discovery.kind === "plan" ? proposal.discovery.plan.flows.map((flow) => flow.id) : [];
    writeFileSync(answers, JSON.stringify({ match: "yes", flows, missing: [], goal: "" }));
    expect(approve({ dir: out, answers, rules: RULES }).kind).toBe("approved");
    const plan = JSON.parse(readFileSync(join(out, APPROVED_PLAN_FILE), "utf8")) as Plan;
    const approval = JSON.parse(readFileSync(join(out, APPROVAL_FILE), "utf8")) as PlanApproval;
    expect(validatePlan(plan, RULES).ok).toBe(true);
    expect(approval.kind).toBe("customer");
    expect(approvalMatches(plan, approval).ok).toBe(true);
  });

  it("writes a proposal holding the question for a page that isn't a form", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(options(`${pagesOrigin}/about`, out));
    expect(result.ok && result.proposal.discovery).toMatchObject({ kind: "question", reason: "not-a-form" });
    expect(result.ok && result.proposal.discovery).not.toHaveProperty("plan");
    expect(existsSync(join(out, PROPOSAL_FILE))).toBe(true);
  });

  it("refuses a page that redirects off loopback and writes no folder", async () => {
    const out = join(tempDir(), "run");
    const result = await planView(options(`${pagesOrigin}/away`, out));
    expect(result.ok).toBe(false);
    expect(existsSync(out)).toBe(false);
  });
});

describe("npm run discover", () => {
  const lines: string[] = [];
  const output = { out: (line: string) => lines.push(line), err: (line: string) => lines.push(line) };
  const knowledge = (): Knowledge => ({ rules: RULES, patterns: PATTERNS, limits: { maxFlows: 40, maxStepsPerFlow: 20 } });

  it("plans, then approves with a no and writes no approval", async () => {
    const out = join(tempDir(), "run");
    expect(await main(["plan", "--url", fixtures.pageUrl("fx-01"), "--out", out], output, knowledge)).toBe(0);
    expect(lines.at(-1)).toMatch(/^Wrote .*proposal\.json: a plan of \d+ flows for pattern\.forms\.signup/);
    const answers = join(tempDir(), "answers.json");
    writeFileSync(answers, JSON.stringify({ match: "no", flows: [], missing: [], goal: "" }));
    expect(await main(["approve", "--dir", out, "--answers", answers], output, knowledge)).toBe(1);
    expect(existsSync(join(out, APPROVAL_FILE))).toBe(false);
  });

  it("refuses a URL that isn't loopback, and a mix of the two commands' options", async () => {
    expect(await main(["plan", "--url", "https://example.com/", "--out", join(tempDir(), "run")], output, knowledge)).toBe(2);
    expect(lines.at(-1)).toMatch(/isn't a loopback host/);
    expect(await main(["plan", "--url", "http://127.0.0.1/", "--dir", tempDir()], output, knowledge)).toBe(2);
    expect(await main(["approve", "--dir", tempDir()], output, knowledge)).toBe(2);
  });
});
