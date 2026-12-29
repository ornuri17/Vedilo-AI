// approve: answers in, an approved plan and a customer approval out, or no approval at all.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approvalMatches, planHash, validatePlan, type Plan, type PlanApproval } from "@ally-ai/shared";
import { approve, parseAnswers, APPROVAL_FILE, APPROVED_PLAN_FILE, EXAMPLES_FILE, type ExamplesFile } from "../src/approve.ts";
import { stepTargets } from "../src/fingerprint.ts";
import { proposalFor, PROPOSAL_FILE, type Proposal } from "../src/plan.ts";
import { NOT_A_FORM_VIEW, PATTERNS, RULES, SIGN_UP_VIEW, tempDir } from "./helpers.ts";

const NOW = () => new Date("2026-12-29T10:00:00.000Z");

/** A run folder holding the proposal for `view`, as `plan` writes it. */
function runFolder(view = SIGN_UP_VIEW): { dir: string; proposal: Proposal } {
  const dir = join(tempDir(), "run");
  mkdirSync(dir);
  const proposal = proposalFor(view, [], { patterns: PATTERNS, rules: RULES });
  writeFileSync(join(dir, PROPOSAL_FILE), JSON.stringify(proposal));
  return { dir, proposal };
}

function answersFile(answers: unknown): string {
  const file = join(tempDir(), "answers.json");
  writeFileSync(file, JSON.stringify(answers));
  return file;
}

const flowIds = (proposal: Proposal) => (proposal.discovery.kind === "plan" ? proposal.discovery.plan.flows.map((flow) => flow.id) : []);
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;
const run = (dir: string, answers: unknown) => approve({ dir, answers: answersFile(answers), rules: RULES, now: NOW });

describe("approve", () => {
  it("writes an approved plan that passes validatePlan and a customer approval bound to that file", () => {
    const { dir, proposal } = runFolder();
    expect(proposal.discovery.kind).toBe("plan");
    const result = run(dir, { match: "yes", flows: flowIds(proposal), missing: [], goal: "" });
    expect(result.kind).toBe("approved");

    const plan = readJson<Plan>(join(dir, APPROVED_PLAN_FILE));
    const approval = readJson<PlanApproval>(join(dir, APPROVAL_FILE));
    expect(validatePlan(plan, RULES).ok).toBe(true);
    expect(approval).toMatchObject({ kind: "customer", approvedBy: "customer", approvedAt: "2026-12-29T10:00:00.000Z" });
    expect(approval.planHash).toBe(planHash(plan));
    expect(approvalMatches(plan, approval).ok).toBe(true);
    // The target fingerprint covers every step target of the approved plan, with the captured keys.
    expect(approval.fingerprint.map((entry) => entry.target)).toEqual(stepTargets(plan));
    expect(approval.fingerprint.length).toBeGreaterThan(0);
    // A confirmation with nothing corrected saves no example.
    expect(existsSync(join(dir, EXAMPLES_FILE))).toBe(false);
  });

  it("binds to the plan file: an edited plan no longer matches the approval", () => {
    const { dir, proposal } = runFolder();
    run(dir, { match: "yes", flows: flowIds(proposal) });
    const plan = readJson<Plan>(join(dir, APPROVED_PLAN_FILE));
    const approval = readJson<PlanApproval>(join(dir, APPROVAL_FILE));
    const edited: Plan = { ...plan, flows: plan.flows.map((flow, index) => (index === 0 ? { ...flow, goal: `${flow.goal}, edited` } : flow)) };
    expect(approvalMatches(edited, approval).ok).toBe(false);
  });

  it("keeps only the chosen flows, keeps the fingerprint to their targets and saves the dropped ones as examples", () => {
    const { dir, proposal } = runFolder();
    // The pointer flow is the only one with a target, so dropping it leaves its target out of the fingerprint.
    const kept = "keyboard-traversal";
    const dropped = flowIds(proposal).filter((id) => id !== kept);
    expect(dropped).toContain("initial-state-pointer-1");
    const result = run(dir, { match: "yes", flows: [kept], missing: ["Sign up with a phone number"], goal: "Create an account" });
    expect(result.kind).toBe("approved");
    const plan = readJson<Plan>(join(dir, APPROVED_PLAN_FILE));
    expect(plan.flows.map((flow) => flow.id)).toEqual([kept]);
    const approval = readJson<PlanApproval>(join(dir, APPROVAL_FILE));
    expect(proposal.discovery.kind === "plan" && proposal.discovery.fingerprint.length).toBe(1);
    expect(approval.fingerprint).toEqual([]);

    const { format, examples } = readJson<ExamplesFile>(join(dir, EXAMPLES_FILE));
    expect(format).toBe("ally-ai.examples/v1");
    expect(examples.filter((example) => example.label === "flow-dropped").map((example) => "flow" in example && example.flow)).toEqual(dropped);
    expect(examples).toContainEqual({ label: "flow-missing", pattern: "pattern.forms.signup", description: "Sign up with a phone number", answeredAt: "2026-12-29T10:00:00.000Z" });
    expect(examples).toContainEqual({ label: "goal", pattern: "pattern.forms.signup", goal: "Create an account", answeredAt: "2026-12-29T10:00:00.000Z" });
  });

  it("writes no approval for a no to the match question, and saves the correction with the view's facts only", () => {
    const { dir, proposal } = runFolder();
    const result = run(dir, { match: "no", flows: flowIds(proposal), missing: [], goal: "" });
    expect(result.kind).toBe("declined");
    expect(existsSync(join(dir, APPROVAL_FILE))).toBe(false);
    expect(existsSync(join(dir, APPROVED_PLAN_FILE))).toBe(false);
    const { examples } = readJson<ExamplesFile>(join(dir, EXAMPLES_FILE));
    expect(examples).toEqual([{ label: "not-this-pattern", pattern: "pattern.forms.signup", confidence: 1, facts: proposal.facts, answeredAt: "2026-12-29T10:00:00.000Z" }]);
    // No page text: the facts hold no accessible name.
    expect(JSON.stringify(examples)).not.toMatch(/Create account|Email|Password/);
  });

  it("refuses answers that name a flow the proposal doesn't have, and writes nothing", () => {
    for (const match of ["yes", "no"]) {
      const { dir, proposal } = runFolder();
      const result = run(dir, { match, flows: [...flowIds(proposal), "delete-account"] });
      expect(result).toEqual({ kind: "refused", reason: "the answers name flows the proposal doesn't have: delete-account" });
      expect(readdirSync(dir)).toEqual([PROPOSAL_FILE]);
    }
  });

  it("never overwrites an approval", () => {
    const { dir, proposal } = runFolder();
    expect(run(dir, { match: "yes", flows: flowIds(proposal) }).kind).toBe("approved");
    const first = readFileSync(join(dir, APPROVAL_FILE), "utf8");
    const again = run(dir, { match: "yes", flows: flowIds(proposal).slice(0, 1) });
    expect(again.kind).toBe("refused");
    expect(readFileSync(join(dir, APPROVAL_FILE), "utf8")).toBe(first);
  });

  it("refuses a yes that keeps no flow", () => {
    const { dir } = runFolder();
    expect(run(dir, { match: "yes", flows: [] })).toEqual({ kind: "refused", reason: "the answers keep no flow, so there is no plan to approve" });
    expect(readdirSync(dir)).toEqual([PROPOSAL_FILE]);
  });

  it("refuses a proposal that holds a question: there is no plan to approve", () => {
    const { dir, proposal } = runFolder(NOT_A_FORM_VIEW);
    expect(proposal.discovery.kind).toBe("question");
    const result = run(dir, { match: "yes", flows: [] });
    expect(result.kind).toBe("refused");
    expect(result.kind === "refused" && result.reason).toMatch(/holds a question, not a plan/);
    expect(readdirSync(dir)).toEqual([PROPOSAL_FILE]);
  });

  it("refuses a folder with no proposal and an answers file that isn't JSON", () => {
    expect(approve({ dir: tempDir(), answers: answersFile({ match: "yes", flows: [] }), rules: RULES }).kind).toBe("refused");
    const { dir } = runFolder();
    const bad = join(tempDir(), "answers.json");
    writeFileSync(bad, "{ not json");
    expect(approve({ dir, answers: bad, rules: RULES })).toMatchObject({ kind: "refused", reason: expect.stringMatching(/isn't valid JSON/) });
  });
});

describe("parseAnswers", () => {
  it("reads the four answers and scrubs the person's words", () => {
    expect(parseAnswers({ match: "yes", flows: ["a"], missing: ["  Invite  a\nteammate  ", " "], goal: "Sign up as qa@example.com" })).toEqual({
      ok: true,
      answers: { match: "yes", flows: ["a"], missing: ["Invite a teammate"], goal: "Sign up as [email]" },
    });
    expect(parseAnswers({ match: "no" })).toEqual({ ok: true, answers: { match: "no", flows: [], missing: [], goal: "" } });
  });

  it.each([
    [[], "the answers must be a JSON object"],
    [{ match: true, flows: [] }, `match must be "yes" or "no"`],
    [{ match: "yes", flows: "all" }, "flows must be a list of strings"],
    [{ match: "yes", flows: ["a", "a"] }, "flows names a flow more than once"],
    [{ match: "yes", flows: [], missing: [1] }, "missing must be a list of strings"],
    [{ match: "yes", flows: [], goal: 3 }, "goal must be a string"],
    [{ match: "yes", flows: [], goal: "x".repeat(1001) }, "an answer is longer than 1000 characters"],
    [{ match: "yes", flows: [], missing: Array.from({ length: 21 }, () => "x") }, "missing lists more than 20 flows"],
    [{ match: "yes", flows: [], planHash: "f".repeat(64) }, "unknown answer fields: planHash"],
  ])("refuses %j", (input, reason) => {
    expect(parseAnswers(input)).toEqual({ ok: false, reason });
  });
});
