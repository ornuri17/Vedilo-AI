import { describe, expect, it } from "vitest";
import type { Finding } from "@ally-ai/shared";
import { foldFindings, type JudgedPage } from "../src/index.ts";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "run-abc",
    runId: "run",
    flowId: "initial-state",
    stepId: "s1",
    rule: { id: "rule.controls.accessible-name", version: 1 },
    wcag: ["4.1.2"],
    verdict: "confirmed_failure",
    evidenceStrength: "dom",
    ruleApplicationConfidence: 0.9,
    element: { role: "link", name: "", semanticKey: "k-logo", treePath: "banner/link", text: "" },
    expected: "a name",
    observed: "no name",
    evidence: [{ kind: "tree_diff", ref: "page-001/tree_diff/a.json" }],
    assumptions: [],
    limitations: [],
    severity: "serious",
    ...overrides,
  };
}

const SCENARIOS = { "initial-state": "initial-state", "initial-state-pointer-1": "initial-state", "keyboard-traversal": "keyboard-traversal" };
const page = (id: string, template: string, findings: Finding[]): JudgedPage => ({ page: id, template, findings, scenarios: SCENARIOS });
const ref = (name: string) => ({ kind: "tree_diff" as const, ref: name });

describe("foldFindings", () => {
  it("folds one component's finding on the pages of a template into one finding with each page once, in crawl order", () => {
    const folded = foldFindings("site", [
      page("/", "t1", [finding({ evidence: [ref("p1")] })]),
      page("/b", "t1", [finding({ evidence: [ref("p2")], assumptions: ["one"] }), finding({ evidence: [ref("p2")] })]),
      page("/a", "t1", [finding({ evidence: [ref("p3")], assumptions: ["one", "two"] })]),
    ]);
    expect(folded).toHaveLength(1);
    expect(folded[0]!.pages).toEqual(["/", "/b", "/a"]);
    expect(folded[0]!.evidence).toEqual([ref("p1"), ref("p2"), ref("p3")]);
    expect(folded[0]!.assumptions).toEqual(["one", "two"]);
    expect(folded[0]!.runId).toBe("site");
    expect(folded[0]!.id).toMatch(/^site-[0-9a-f]{12}$/);
  });

  it("keeps one finding per template, and apart what differs in rule, criteria or component", () => {
    const folded = foldFindings("site", [
      page("/", "t1", [finding(), finding({ element: { role: "link", name: "", semanticKey: "k-other", treePath: "banner/link", text: "" } })]),
      page("/x", "t2", [finding(), finding({ rule: { id: "rule.controls.role-exposed", version: 1 } }), finding({ wcag: ["1.3.1"] })]),
    ]);
    expect(folded.map((each) => [each.rule.id, each.wcag.join("+"), each.element?.semanticKey, each.pages])).toEqual([
      ["rule.controls.accessible-name", "4.1.2", "k-logo", ["/"]],
      ["rule.controls.accessible-name", "4.1.2", "k-other", ["/"]],
      ["rule.controls.accessible-name", "4.1.2", "k-logo", ["/x"]],
      ["rule.controls.role-exposed", "4.1.2", "k-logo", ["/x"]],
      ["rule.controls.accessible-name", "1.3.1", "k-logo", ["/x"]],
    ]);
    expect(new Set(folded.map((each) => each.id)).size).toBe(5);
  });

  it("keys a page-wide finding by its flow's scenario, as judge does", () => {
    const pageWide = (flowId: string) => {
      const { element: _element, ...rest } = finding({ flowId, rule: { id: "rule.focus.order", version: 1 }, wcag: ["2.4.3"] });
      return rest;
    };
    const folded = foldFindings("site", [page("/", "t1", [pageWide("initial-state")]), page("/a", "t1", [pageWide("initial-state-pointer-1"), pageWide("keyboard-traversal")])]);
    expect(folded.map((each) => [each.flowId, each.pages])).toEqual([
      ["initial-state", ["/", "/a"]],
      ["keyboard-traversal", ["/a"]],
    ]);
  });

  it("leads with the strongest verdict and keeps the highest severity", () => {
    const folded = foldFindings("site", [
      page("/", "t1", [finding({ verdict: "suspected_failure", observed: "maybe", severity: "critical" })]),
      page("/a", "t1", [finding({ verdict: "confirmed_failure", observed: "surely", severity: "moderate", stepId: "s2" })]),
    ]);
    expect(folded[0]).toMatchObject({ verdict: "confirmed_failure", observed: "surely", stepId: "s2", severity: "critical", pages: ["/", "/a"] });
  });

  it("passes a finding that already names its pages through unchanged", () => {
    const site = finding({ id: "site-check", pages: ["/", "/a"], rule: { id: "rule.site.consistent-help", version: 1 } });
    expect(foldFindings("site", [page("/", "t1", [site, finding()])])).toEqual([expect.objectContaining({ pages: ["/"] }), site]);
  });
});
