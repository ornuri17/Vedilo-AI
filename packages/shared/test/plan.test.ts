import { describe, expect, it } from "vitest";
import {
  approvalMatches,
  looksLikeSelector,
  planHash,
  stricterRisk,
  validatePlan,
  type Plan,
  type PlanIssueCode,
  type Rule,
  type RuleLookup,
} from "../src/index.ts";

const focusOrder: Rule = {
  id: "rule.focus.order",
  version: 1,
  wcag: ["2.4.3"],
  appliesWhen: ["an action moves focus"],
  preconditions: [],
  requiredEvidence: { suspected_failure: ["focus lands out of order"], pass: ["focus follows the order"] },
  acceptedImplementations: [],
  notThisRule: [],
  inconclusiveWhen: [],
  limitations: [],
  minEvidenceStrength: "browser_interaction",
};
const rules: RuleLookup = {
  get: (id, version) => (id === focusOrder.id && version === 1 ? focusOrder : undefined),
  has: (id) => id === focusOrder.id,
};

function plan(): Plan {
  return {
    format: "ally-ai.plan/v1",
    planId: "plan_test",
    target: { url: "http://localhost/page", classification: "email-signup", confidence: 0.9 },
    source: "reference-planner",
    createdAt: "2026-12-17T00:00:00Z",
    flows: [
      {
        id: "empty-submit",
        scenario: "empty-submit",
        goal: "Submit the form with every field empty",
        dependsOn: [],
        allowedSensitiveActions: [],
        stop: { kind: "after-step", step: "s1" },
        steps: [
          {
            id: "s1",
            intent: "Activate the submit button by keyboard",
            target: { role: "button", name: "Create account" },
            action: { type: "keyboard", keys: ["Enter"] },
            risk: "submit",
            pre: [{ kind: "target-resolves", target: { role: "button", name: "Create account" } }],
            post: [],
            settleBudgetMs: 1500,
            expect: [{ rule: { id: "rule.focus.order", version: 1 }, wcag: "2.4.3", source: "pattern.forms.validation" }],
          },
        ],
      },
    ],
  };
}

function codes(input: unknown): PlanIssueCode[] {
  const result = validatePlan(input, rules);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

describe("validatePlan", () => {
  it("accepts a well-formed plan", () => {
    expect(validatePlan(plan(), rules).ok).toBe(true);
  });

  it("rejects unknown keys, so a selector can't be added beside a target", () => {
    const bad = plan() as unknown as { flows: { steps: Record<string, unknown>[] }[] };
    bad.flows[0]!.steps[0]!.selector = "#submit";
    expect(codes(bad)).toContain("SCHEMA");
  });

  it("rejects a literal typed value: values come from a source", () => {
    const bad = plan();
    bad.flows[0]!.steps[0]!.action = { type: "type", value: "hunter2" } as never;
    expect(codes(bad)).toContain("SCHEMA");
  });

  it("rejects duplicate flow and step ids", () => {
    const bad = plan();
    bad.flows.push(structuredClone(bad.flows[0]!));
    bad.flows[0]!.steps.push(structuredClone(bad.flows[0]!.steps[0]!));
    expect(codes(bad).filter((code) => code === "DUPLICATE_ID")).toHaveLength(2);
  });

  it("rejects unknown dependencies and cycles", () => {
    const missing = plan();
    missing.flows[0]!.dependsOn = ["nowhere"];
    expect(codes(missing)).toContain("UNKNOWN_DEPENDENCY");

    const cycle = plan();
    const second = { ...structuredClone(cycle.flows[0]!), id: "valid-submit", scenario: "valid-submit" as const };
    cycle.flows[0]!.dependsOn = ["valid-submit"];
    second.dependsOn = ["empty-submit"];
    cycle.flows.push(second);
    expect(codes(cycle)).toContain("DEPENDENCY_CYCLE");
  });

  it("rejects a rule version that doesn't exist, and a criterion the rule doesn't cover", () => {
    const unknown = plan();
    unknown.flows[0]!.steps[0]!.expect[0]!.rule.version = 9;
    expect(codes(unknown)).toContain("UNKNOWN_RULE_VERSION");

    const wcag = plan();
    wcag.flows[0]!.steps[0]!.expect[0]!.wcag = "4.1.3";
    expect(codes(wcag)).toContain("WCAG_NOT_IN_RULE");
  });

  it("allows a sensitive risk only when the flow names it, and never delete or pay", () => {
    const invite = plan();
    invite.flows[0]!.steps[0]!.risk = "outbound_message";
    expect(codes(invite)).toContain("RISK_NOT_ALLOWED");
    invite.flows[0]!.allowedSensitiveActions = ["outbound_message"];
    expect(codes(invite)).toEqual([]);

    const pay = plan();
    pay.flows[0]!.steps[0]!.risk = "pay";
    pay.flows[0]!.allowedSensitiveActions = ["pay"];
    expect(codes(pay)).toContain("RISK_NEVER_ALLOWED");
  });

  it("rejects a step declared below the risk its action carries", () => {
    const typing = plan();
    typing.flows[0]!.steps[0]!.action = { type: "fill-view", variant: "valid" };
    typing.flows[0]!.steps[0]!.risk = "read";
    expect(codes(typing)).toContain("RISK_BELOW_ACTION");
    const submitting = plan();
    submitting.flows[0]!.steps[0]!.risk = "type";
    expect(codes(submitting)).toContain("RISK_BELOW_ACTION");
  });

  it("rejects email addresses and codes written into the plan", () => {
    const bad = plan();
    bad.flows[0]!.goal = "Sign up as sam@example.com";
    expect(codes(bad)).toContain("LITERAL_SECRET");
    const code = plan();
    code.flows[0]!.steps[0]!.intent = "Type the code 482913";
    expect(codes(code)).toContain("LITERAL_SECRET");
    // Ids too: a site run's old default run id, a 14-digit time, put one in every plan id (#232).
    const id = plan();
    id.planId = "plan_site-20261231143005_page-001";
    expect(codes(id)).toContain("LITERAL_SECRET");
    const dashed = plan();
    dashed.planId = "plan_site-2026-12-31-14-30-05_page-001";
    expect(codes(dashed)).not.toContain("LITERAL_SECRET");
  });

  it("requires a stop condition that names a step of the flow", () => {
    const none = plan();
    delete (none.flows[0] as { stop?: unknown }).stop;
    expect(codes(none)).toContain("NO_STOP_CONDITION");
    const wrong = plan();
    wrong.flows[0]!.stop = { kind: "after-step", step: "s9" };
    expect(codes(wrong)).toContain("UNKNOWN_STOP_STEP");
  });

  it("rejects a selector disguised as a name, and an acting step without a target", () => {
    const selector = plan();
    selector.flows[0]!.steps[0]!.target = { role: "button", name: "#submit-btn" };
    expect(codes(selector)).toContain("SELECTOR_IN_TARGET");

    const untargeted = plan();
    delete untargeted.flows[0]!.steps[0]!.target;
    expect(codes(untargeted)).toContain("TARGET_REQUIRED");
  });

  it("accepts view-level steps without a target, for views that appear later", () => {
    const multi = plan();
    multi.flows[0]!.onNewView = [
      { id: "v1", intent: "Fill the new view's fields", action: { type: "fill-view", variant: "valid" }, risk: "type", pre: [], post: [], settleBudgetMs: 1000, expect: [] },
      { id: "v2", intent: "Submit the new view", action: { type: "submit-view" }, risk: "submit", pre: [], post: [], settleBudgetMs: 1500, expect: [] },
    ];
    expect(codes(multi)).toEqual([]);
    multi.flows[0]!.onNewView[1]!.id = "s1";
    expect(codes(multi)).toContain("DUPLICATE_ID");
  });

  it("caps the plan's size", () => {
    const big = plan();
    for (let i = 2; i <= 21; i++) big.flows[0]!.steps.push({ ...structuredClone(big.flows[0]!.steps[0]!), id: `s${i}` });
    expect(codes(big)).toContain("PLAN_TOO_LARGE");
  });
});

describe("selectors and risk", () => {
  it("recognises selectors but not ordinary names", () => {
    for (const selector of ["#email", ".btn-primary", "//button[1]", "css=button", "input[name=email]", "form > button"]) {
      expect(looksLikeSelector(selector), selector).toBe(true);
    }
    for (const name of ["Create account", "Email", "#1 pick for teams", "Continue", "Terms of Service"]) {
      expect(looksLikeSelector(name), name).toBe(false);
    }
  });

  it("picks the stricter risk class", () => {
    expect(stricterRisk("submit", "outbound_message")).toBe("outbound_message");
    expect(stricterRisk("pay", "type")).toBe("pay");
  });
});

describe("approval", () => {
  const approval = (hash: string) => ({ planHash: hash, kind: "fixture", approvedBy: "benchmark", approvedAt: "2026-12-17T00:00:00Z", fingerprint: [] });

  it("binds to the exact plan, independent of key order", () => {
    const original = plan();
    const reverse = (value: unknown): unknown =>
      Array.isArray(value) ? value.map(reverse)
        : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverse(v)]))
        : value;
    const reordered = reverse(original) as Plan;
    expect(planHash(reordered)).toBe(planHash(original));
    expect(approvalMatches(original, approval(planHash(original))).ok).toBe(true);
  });

  it("is void once the plan changes", () => {
    const original = plan();
    const hash = planHash(original);
    original.flows[0]!.steps[0]!.settleBudgetMs = 9000;
    expect(approvalMatches(original, approval(hash))).toMatchObject({ ok: false });
  });
});
