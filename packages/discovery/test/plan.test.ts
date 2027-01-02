// The plan builder, with snapshots and pattern entries written in the test. The entries are made
// up for the test and are not the seed entries of kb/patterns (Card 5); the rules are the real
// registry in kb/rules.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadRules, type PatternEntry, type PatternIntent, type RuleRegistry, type ViewFact } from "@vedilo/kb";
import type { A11yNode, A11ySnapshot, Plan, PlanFlow, Scenario } from "@vedilo/shared";
import { planFor } from "../../../fixtures/harness/src/planner.ts";
import { checkDiscoveredPlan, discoverPlan, expectationSources, planFromEntries, universalPatterns, viewFacts, type Discovery } from "../src/index.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const RULES = loadRules(join(ROOT, "kb", "rules")).registry;

type NodeSpec = Partial<A11yNode> & { key: string; role: string; tag?: string; attributes?: Record<string, string> };
const BOX = { x: 0, y: 0, width: 200, height: 30 };

/** A visible snapshot under a root; a node is a child of the root unless it names a parent. */
function snapshot(specs: NodeSpec[]): A11ySnapshot {
  const relations = () => ({ labelledBy: [], describedBy: [], errorMessage: [], controls: [] });
  const nodes: Record<string, A11yNode> = {
    root: { key: "root", role: "RootWebArea", name: "", description: "", nameSource: "none", states: {}, relations: relations(), children: [], treePath: "document", bounds: BOX },
  };
  for (const { tag, attributes, ...spec } of specs) {
    nodes[spec.key] = {
      name: "",
      description: "",
      nameSource: spec.name ? "label" : "none",
      states: {},
      relations: relations(),
      children: [],
      treePath: `${spec.role}[${spec.name ?? ""}]`,
      parent: "root",
      bounds: BOX,
      dom: { tag: tag ?? "div", attributes: attributes ?? {}, pointerCursor: false, clickSignals: [], fixedOrSticky: false },
      ...spec,
    };
  }
  for (const node of Object.values(nodes)) if (node.parent) nodes[node.parent]!.children.push(node.key);
  return { url: "https://test.invalid/", takenAt: "2026-12-29T00:00:00.000Z", viewport: { width: 1280, height: 800 }, scroll: { x: 0, y: 0 }, focusedKey: "root", rootKey: "root", nodes, order: Object.keys(nodes) };
}

const SIGN_UP_VIEW = snapshot([
  { key: "form", role: "form", tag: "form" },
  { key: "email", role: "textbox", name: "Email", tag: "input", attributes: { type: "email", autocomplete: "email" }, parent: "form" },
  { key: "password", role: "textbox", name: "Password", tag: "input", attributes: { type: "password", autocomplete: "new-password" }, parent: "form" },
  { key: "submit", role: "button", name: "Create account", tag: "button", parent: "form" },
  { key: "terms", role: "button", name: "Read the terms", tag: "button" },
  { key: "fake", role: "generic", text: "Continue with a code", dom: { tag: "div", attributes: {}, pointerCursor: true, clickSignals: ["own-listener"], fixedOrSticky: false } },
]);

const NOT_A_FORM_VIEW = snapshot([
  { key: "main", role: "main", tag: "main" },
  { key: "heading", role: "heading", name: "Welcome", parent: "main" },
  { key: "more", role: "button", name: "Learn more", tag: "button", parent: "main" },
]);

const intent = (scenario: Scenario, rules: string[], requires: PatternIntent["requires"] = []): PatternIntent => ({ scenario, goal: `Goal for ${scenario}`, requires, rules });

function entry(id: string, signals: PatternEntry["signals"], intents: PatternIntent[]): PatternEntry {
  return { id, scope: "pattern", appliesTo: [id.split(".").at(-1)!], provenance: { author: "test", derivedFrom: [] }, status: "active", version: 1, signals, intents, file: `${id.split(".").slice(1).join("/")}.md`, body: "" };
}

/** The reference planner's scenario-to-rule map, written as entries: the flows every view gets, and sign-up's. */
const ANY_VIEW = entry("pattern.views.any-view", [], [
  intent("initial-state", ["rule.forms.label-present", "rule.controls.accessible-name", "rule.controls.role-exposed", "rule.reading.meaningful-sequence", "rule.forms.instructions-reachable", "rule.forms.input-purpose", "rule.labels.descriptive", "rule.hover.content-on-hover", "rule.tables.structure", "rule.flash.three-flashes", "rule.media.alternative-present", "rule.media.captions-present", "rule.media.description-or-alternative", "rule.media.audio-description", "rule.media.live-captions", "rule.media.speech-text", "rule.timing.meta-refresh", "rule.timing.page-timer", "rule.forms.error-prevention", "rule.layout.reflow", "rule.layout.orientation", "rule.text.resize", "rule.text.spacing", "rule.page.title", "rule.page.language", "rule.media.audio-control", "rule.page.bypass-blocks", "rule.controls.label-in-name", "rule.contrast.text-minimum", "rule.contrast.non-text", "rule.targets.minimum-size"]),
  intent("keyboard-traversal", ["rule.keyboard.operable", "rule.focus.order", "rule.focus.visible", "rule.focus.not-obscured", "rule.keyboard.widget-keys", "rule.controls.state-exposed", "rule.context.on-focus"]),
  intent("open-dialog", ["rule.keyboard.no-trap", "rule.focus.order", "rule.focus.dialog"], ["has-dialog-opener"]),
]);
const ERROR_RULES = ["rule.forms.error-described-in-text", "rule.forms.error-associated", "rule.forms.error-suggestion", "rule.status.message-announced", "rule.focus.order"];
const SIGNUP = entry(
  "pattern.forms.signup",
  [
    { fact: "has-fields", weight: 0.2 },
    { fact: "has-submit", weight: 0.2 },
    { purpose: "new-password", weight: 0.4 },
    { purpose: "email", weight: 0.2 },
  ],
  [
    intent("fill-form", ["rule.keyboard.operable", "rule.auth.paste-allowed", "rule.context.on-input"], ["has-fields"]),
    intent("empty-submit", ERROR_RULES, ["has-fields"]),
    intent("invalid-submit", ERROR_RULES, ["has-fields"]),
    intent("valid-submit", ["rule.status.message-announced", "rule.focus.order", "rule.keyboard.operable"], ["has-fields"]),
    intent("next-step", ["rule.forms.redundant-entry", "rule.focus.order"], ["has-fields"]),
  ],
);
const PATTERNS = [SIGNUP, ANY_VIEW];
/** The expectation sources PATTERNS allow, for checkDiscoveredPlan called by hand. */
const SOURCES = expectationSources(PATTERNS.flatMap((entry) => entry.intents.map((intent) => ({ pattern: entry.id, intent }))));

function planOf(discovery: Discovery): Extract<Discovery, { kind: "plan" }> {
  if (discovery.kind !== "plan") throw new Error(`expected a plan, got ${JSON.stringify(discovery)}`);
  return discovery;
}

const allSteps = (plan: Plan) => plan.flows.flatMap((flow) => [...flow.steps, ...(flow.onNewView ?? [])]);

/** What Card 5's parity measure compares: flow id, scenario, step action, target, rule id, version and wcag. */
function parityRows(plan: Plan): string[] {
  return plan.flows
    .flatMap((flow) =>
      [...flow.steps, ...(flow.onNewView ?? [])].flatMap((step) =>
        step.expect.map((expectation) => JSON.stringify([flow.id, flow.scenario, step.action, step.target ?? null, expectation.rule.id, expectation.rule.version, expectation.wcag])),
      ),
    )
    .sort();
}

/** The real registry, with `latest` replaced: for a registry that hands out what it doesn't hold. */
function withLatest(latest: RuleRegistry["latest"]): RuleRegistry {
  return { get: (id, version) => RULES.get(id, version), has: (id) => RULES.has(id), all: () => RULES.all(), ids: () => RULES.ids(), latest };
}

describe("discoverPlan on a sign-up-like view", () => {
  const discovery = planOf(discoverPlan(SIGN_UP_VIEW, { patterns: PATTERNS, rules: RULES }));

  it("classifies the view and gives a plan whose source is discovery", () => {
    expect(discovery.pattern).toBe("pattern.forms.signup");
    expect(discovery.plan.source).toBe("discovery");
    expect(discovery.plan.target).toEqual({ url: SIGN_UP_VIEW.url, classification: "pattern.forms.signup", confidence: 1 });
    expect(discovery.plan.flows.map((flow) => flow.id)).toEqual([
      "initial-state",
      "initial-state-media",
      "initial-state-pointer-1",
      "keyboard-traversal",
      "fill-form",
      "empty-submit",
      "invalid-submit",
      "valid-submit",
      "open-dialog-1",
      "dialog-focus-1",
    ]);
  });

  it("passes validatePlan and the discovery checks again, and every expectation resolves in the registry", () => {
    const facts = viewFacts(SIGN_UP_VIEW);
    const requires = new Map(discovery.plan.flows.map((flow) => [flow.id, [] as ViewFact[]]));
    expect(checkDiscoveredPlan(discovery.plan, SIGN_UP_VIEW, { facts, rules: RULES, requires, sources: SOURCES }).ok).toBe(true);
    const expectations = allSteps(discovery.plan).flatMap((step) => step.expect);
    expect(expectations.length).toBeGreaterThan(0);
    for (const expectation of expectations) {
      const rule = RULES.get(expectation.rule.id, expectation.rule.version);
      expect(rule, expectation.rule.id).toBeDefined();
      expect(rule!.version).toBe(RULES.latest(expectation.rule.id)!.version);
      expect(rule!.wcag).toContain(expectation.wcag);
      expect(expectation.source).toMatch(/^pattern\.(forms\.signup|views\.any-view)\.[a-z-]+$/);
    }
  });

  it("names each expectation's source as the entry and scenario it came from", () => {
    const dialog = discovery.plan.flows.find((flow) => flow.id === "open-dialog-1")!;
    expect(new Set(dialog.steps[0]!.expect.map((expectation) => expectation.source))).toEqual(new Set(["pattern.views.any-view.open-dialog"]));
    const valid = discovery.plan.flows.find((flow) => flow.id === "valid-submit")!;
    expect(new Set(valid.onNewView!.flatMap((step) => step.expect.map((expectation) => expectation.source)))).toEqual(new Set(["pattern.forms.signup.next-step"]));
  });

  it("has the reference planner's flows, actions, targets, rules and criteria for the same scenario-to-rule map", () => {
    const reference = planFor(SIGN_UP_VIEW, { planId: "reference", url: SIGN_UP_VIEW.url, createdAt: SIGN_UP_VIEW.takenAt, rules: RULES });
    expect(parityRows(discovery.plan)).toEqual(parityRows(reference));
  });

  it("lists the intents it planned and skips none", () => {
    expect(discovery.skipped).toEqual([]);
    expect(discovery.intents).toContainEqual({ pattern: "pattern.forms.signup", scenario: "next-step", flows: ["valid-submit"] });
    expect(discovery.intents).toContainEqual({ pattern: "pattern.views.any-view", scenario: "initial-state", flows: ["initial-state", "initial-state-media", "initial-state-pointer-1"] });
  });

  it("caps pointer and dialog flows like the reference planner", () => {
    const capped = planOf(discoverPlan(SIGN_UP_VIEW, { patterns: PATTERNS, rules: RULES, maxPointerCandidates: 0, maxDialogOpeners: 0 }));
    expect(capped.plan.flows.some((flow) => flow.scenario === "open-dialog" || flow.id.startsWith("initial-state-pointer"))).toBe(false);
    expect(capped.skipped).toEqual([{ pattern: "pattern.views.any-view", scenario: "open-dialog", missing: [], noTargets: true }]);
  });
});

/** Signals any view with fields matches fully, for views that lack sign-up's purposes. */
const FORM_ONLY: PatternEntry["signals"] = [{ fact: "has-fields", weight: 1 }];

describe("intents whose requires don't hold", () => {
  it("are left out and listed with the facts the view lacks", () => {
    const authOnly = entry("pattern.forms.signup", FORM_ONLY, [intent("fill-form", ["rule.keyboard.operable"], ["has-fields"]), intent("empty-submit", ERROR_RULES, ["has-auth-field", "has-role-exposed-candidate"])]);
    const view = snapshot([
      { key: "form", role: "form", tag: "form" },
      { key: "email", role: "textbox", name: "Email", tag: "input", attributes: { type: "email", autocomplete: "email" }, parent: "form" },
      { key: "submit", role: "button", name: "Join", tag: "button", parent: "form" },
    ]);
    const discovery = planOf(discoverPlan(view, { patterns: [authOnly], rules: RULES, appliesTo: ["signup"] }));
    expect(discovery.plan.flows.map((flow) => flow.id)).toEqual(["fill-form"]);
    expect(discovery.skipped).toEqual([{ pattern: "pattern.forms.signup", scenario: "empty-submit", missing: ["has-auth-field", "has-role-exposed-candidate"] }]);
  });

  it("skip next-step when no valid submit carries it", () => {
    const noValid = entry("pattern.forms.signup", SIGNUP.signals, [intent("fill-form", ["rule.keyboard.operable"]), intent("next-step", ["rule.forms.redundant-entry"])]);
    const discovery = planOf(discoverPlan(SIGN_UP_VIEW, { patterns: [noValid], rules: RULES }));
    expect(discovery.plan.flows.map((flow) => flow.id)).toEqual(["fill-form"]);
    expect(discovery.skipped).toEqual([{ pattern: "pattern.forms.signup", scenario: "next-step", missing: [], needsScenario: "valid-submit" }]);
  });

  it("list an intent whose requires hold but whose dialog openers don't resolve to one element", () => {
    const helpTwice = snapshot([
      ...Object.values(SIGN_UP_VIEW.nodes).filter((node) => node.key !== "root" && node.key !== "terms"),
      { key: "help-1", role: "button", name: "Help", tag: "button" },
      { key: "help-2", role: "button", name: "Help", tag: "button" },
    ]);
    expect(viewFacts(helpTwice).dialogOpeners.length).toBeGreaterThan(0);
    const discovery = planOf(discoverPlan(helpTwice, { patterns: PATTERNS, rules: RULES }));
    expect(discovery.plan.flows.some((flow) => flow.scenario === "open-dialog")).toBe(false);
    expect(discovery.skipped).toEqual([{ pattern: "pattern.views.any-view", scenario: "open-dialog", missing: [], noTargets: true }]);
    expect(discovery.intents.some((planned) => planned.scenario === "open-dialog")).toBe(false);
  });

  it("leave a native media player's buttons out of the dialog openers (#289)", () => {
    const withPlayer = snapshot([
      ...Object.values(SIGN_UP_VIEW.nodes).filter((node) => node.key !== "root"),
      { key: "audio", role: "Audio", tag: "audio" },
      { key: "play", role: "button", name: "play", tag: "input", attributes: { type: "button" }, parent: "audio" },
      { key: "mute", role: "button", name: "mute", tag: "input", attributes: { type: "button" }, parent: "audio" },
      { key: "more", role: "button", name: "show more media controls", tag: "input", attributes: { type: "button" }, parent: "audio" },
    ]);
    expect(viewFacts(withPlayer).dialogOpeners).toEqual([{ role: "button", name: "Read the terms" }]);
    const flows = planOf(discoverPlan(withPlayer, { patterns: PATTERNS, rules: RULES })).plan.flows;
    expect(flows.filter((flow) => flow.scenario === "open-dialog").flatMap((flow) => flow.steps.map((step) => step.target?.name))).toEqual(["Read the terms", "Read the terms"]);
  });

  it("list an intent with no requires that finds nothing to act on", () => {
    const anyView = entry("pattern.views.any-view", [], [intent("keyboard-traversal", ["rule.keyboard.operable"]), intent("open-dialog", ["rule.keyboard.no-trap"])]);
    const signup = entry("pattern.forms.signup", FORM_ONLY, [intent("fill-form", ["rule.keyboard.operable"]), intent("invalid-submit", ERROR_RULES)]);
    const view = snapshot([
      { key: "form", role: "form", tag: "form" },
      { key: "email", role: "textbox", name: "Email", tag: "input", attributes: { type: "email", autocomplete: "email" }, parent: "form" },
      { key: "submit", role: "button", name: "Join", tag: "button", parent: "form" },
    ]);
    expect(viewFacts(view).dialogOpeners).toEqual([]);
    const discovery = planOf(discoverPlan(view, { patterns: [signup, anyView], rules: RULES }));
    expect(discovery.plan.flows.map((flow) => flow.id)).toEqual(["keyboard-traversal", "fill-form", "invalid-submit"]);
    expect(discovery.skipped).toEqual([{ pattern: "pattern.views.any-view", scenario: "open-dialog", missing: [], noTargets: true }]);
  });

  it("give a reason, not an empty plan, when none holds", () => {
    const none = entry("pattern.forms.signup", FORM_ONLY, [intent("fill-form", ["rule.keyboard.operable"], ["has-auth-field", "has-dialog-opener"])]);
    const view = snapshot([
      { key: "form", role: "form", tag: "form" },
      { key: "email", role: "textbox", name: "Email", tag: "input", attributes: { type: "email", autocomplete: "email" }, parent: "form" },
      { key: "submit", role: "button", name: "Join", tag: "button", parent: "form" },
    ]);
    const discovery = discoverPlan(view, { patterns: [none], rules: RULES });
    expect(discovery).toMatchObject({ kind: "reason", code: "no-flows" });
  });
});

describe("discovery can't emit an expectation outside the rule registry (acceptance 3 of #68)", () => {
  it("returns a reason when an entry names a rule id the registry lacks", () => {
    const unknown = entry("pattern.forms.signup", SIGNUP.signals, [intent("fill-form", ["rule.keyboard.operable", "rule.made-up.not-in-registry"])]);
    const discovery = discoverPlan(SIGN_UP_VIEW, { patterns: [unknown, ANY_VIEW], rules: RULES });
    expect(discovery).toEqual({ kind: "reason", code: "unknown-rule", reason: expect.any(String), issues: ["pattern.forms.signup: fill-form: rule.made-up.not-in-registry"] });
  });

  it("returns a reason when a universal entry names one", () => {
    const anyView = entry("pattern.views.any-view", [], [intent("keyboard-traversal", ["rule.focus.made-up"])]);
    expect(discoverPlan(SIGN_UP_VIEW, { patterns: [SIGNUP, anyView], rules: RULES })).toMatchObject({ kind: "reason", code: "unknown-rule" });
  });

  it("returns a reason, not a partial plan, when the registry hands out a version it doesn't hold", () => {
    const rules = withLatest((id) => {
      const rule = RULES.latest(id);
      return rule && id === "rule.focus.order" ? { ...rule, version: rule.version + 41 } : rule;
    });
    const discovery = discoverPlan(SIGN_UP_VIEW, { patterns: PATTERNS, rules });
    expect(discovery.kind).toBe("reason");
    if (discovery.kind !== "reason") return;
    expect(discovery.code).toBe("invalid-plan");
    expect(discovery.issues.length).toBeGreaterThan(0);
    expect(discovery.issues.every((issue) => issue.startsWith("UNKNOWN_RULE_VERSION"))).toBe(true);
    expect(discovery).not.toHaveProperty("plan");
  });

  it("returns a reason when the registry hands out a criterion the rule doesn't cover", () => {
    const rules = withLatest((id) => {
      const rule = RULES.latest(id);
      return rule && id === "rule.keyboard.operable" ? { ...rule, wcag: [...rule.wcag, "9.9.9"] } : rule;
    });
    const discovery = discoverPlan(SIGN_UP_VIEW, { patterns: PATTERNS, rules });
    expect(discovery).toMatchObject({ kind: "reason", code: "invalid-plan" });
    if (discovery.kind === "reason") expect(discovery.issues.every((issue) => issue.startsWith("WCAG_NOT_IN_RULE"))).toBe(true);
  });
});

describe("checkDiscoveredPlan", () => {
  const discovery = planOf(discoverPlan(SIGN_UP_VIEW, { patterns: PATTERNS, rules: RULES }));
  const facts = viewFacts(SIGN_UP_VIEW);
  const requires = new Map(discovery.plan.flows.map((flow) => [flow.id, [] as ViewFact[]]));
  const check = (plan: Plan, context: Partial<Parameters<typeof checkDiscoveredPlan>[2]> = {}) => checkDiscoveredPlan(plan, SIGN_UP_VIEW, { facts, rules: RULES, requires, sources: SOURCES, ...context });
  const edit = (change: (plan: Plan) => void): Plan => {
    const copy = structuredClone(discovery.plan) as Plan;
    change(copy);
    return copy;
  };
  const issuesOf = (result: ReturnType<typeof checkDiscoveredPlan>) => (result.ok ? [] : result.issues);

  it("refuses a target that matches no element or more than one", () => {
    const missing = edit((plan) => {
      const step = plan.flows.find((flow) => flow.id === "open-dialog-1")!.steps[0]!;
      step.target = { role: "button", name: "Not on the page" };
    });
    expect(issuesOf(check(missing))).toEqual([expect.stringMatching(/^TARGET_NOT_UNIQUE at flows\.8\.steps\.0\.target: a button target is target_not_found$/)]);
    const twice = snapshot([...Object.values(SIGN_UP_VIEW.nodes).filter((node) => node.key !== "root"), { ...SIGN_UP_VIEW.nodes.terms!, key: "terms-2", children: [] }]);
    const result = checkDiscoveredPlan(discovery.plan, twice, { facts, rules: RULES, requires, sources: SOURCES });
    expect(issuesOf(result)).toContainEqual(expect.stringMatching(/^TARGET_NOT_UNIQUE at flows\.8\.steps\.0\.target: a button target matches 2 elements$/));
  });

  it("refuses a flow whose preconditions don't hold, or that comes from no intent", () => {
    expect(issuesOf(check(discovery.plan, { requires: new Map([...requires, ["fill-form", ["has-auth-field", "has-fields"]]]) }))).toEqual([]);
    const noAuth = viewFacts(snapshot([{ key: "form", role: "form", tag: "form" }]));
    expect(issuesOf(check(discovery.plan, { facts: noAuth, requires: new Map([...requires, ["fill-form", ["has-auth-field"]]]) }))).toEqual([
      "PRECONDITION at flows.4: flow fill-form requires has-auth-field, which the view lacks",
    ]);
    const orphan = new Map(requires);
    orphan.delete("keyboard-traversal");
    expect(issuesOf(check(discovery.plan, { requires: orphan }))).toEqual(["PRECONDITION at flows.3: flow keyboard-traversal comes from no intent"]);
  });

  it("refuses a flow with no stop condition or one that needs cleanup", () => {
    const noStop = edit((plan) => delete (plan.flows[0] as Partial<PlanFlow>).stop);
    expect(issuesOf(check(noStop))).toEqual([expect.stringMatching(/^NO_STOP_CONDITION at flows\.0\.stop/)]);
    const sensitive = edit((plan) => {
      plan.flows[7]!.allowedSensitiveActions = ["account_change"];
    });
    expect(issuesOf(check(sensitive))).toEqual([expect.stringMatching(/^NO_CLEANUP at flows\.7\.allowedSensitiveActions: flow valid-submit allows account_change/)]);
  });

  it("refuses an expectation that comes from no pattern entry, and a plan from another source", () => {
    const invented = edit((plan) => {
      plan.flows[0]!.steps[0]!.expect[0]!.source = "model.guess";
      plan.source = "reference-planner";
    });
    expect(issuesOf(check(invented))).toEqual(["source: is reference-planner, not discovery", "EXPECTATION_SOURCE at flows.0.steps.0.expect.0.source: model.guess is not an intent of the entries used"]);
  });

  it("refuses a pattern-like source no entry used, and a rule its intent doesn't name", () => {
    const madeUp = edit((plan) => {
      plan.flows[0]!.steps[0]!.expect[0]!.source = "pattern.made-up.x";
    });
    expect(issuesOf(check(madeUp))).toEqual(["EXPECTATION_SOURCE at flows.0.steps.0.expect.0.source: pattern.made-up.x is not an intent of the entries used"]);
    const otherRule = edit((plan) => {
      const expectation = plan.flows.find((flow) => flow.id === "keyboard-traversal")!.steps[0]!.expect[0]!;
      expectation.rule = { id: "rule.forms.error-associated", version: RULES.latest("rule.forms.error-associated")!.version };
      expectation.wcag = RULES.latest("rule.forms.error-associated")!.wcag[0]!;
    });
    expect(issuesOf(check(otherRule))).toEqual(["EXPECTATION_SOURCE at flows.3.steps.0.expect.0.rule: pattern.views.any-view.keyboard-traversal names no rule.forms.error-associated"]);
  });

  it("puts no page text in an issue", () => {
    const missing = edit((plan) => {
      plan.flows[8]!.steps[0]!.target = { role: "button", name: "Secret page words" };
    });
    expect(issuesOf(check(missing)).join("\n")).not.toContain("Secret page words");
  });
});

describe("a view discovery can't plan for", () => {
  it("gives a question, not a plan, for a page with no form", () => {
    const discovery = discoverPlan(NOT_A_FORM_VIEW, { patterns: PATTERNS, rules: RULES });
    expect(discovery).toMatchObject({ kind: "question", reason: "not-a-form" });
    expect(discovery).not.toHaveProperty("plan");
  });

  it("gives a question when no entry matches with enough confidence", () => {
    const login = entry("pattern.forms.login", [{ purpose: "current-password", weight: 1 }], SIGNUP.intents);
    expect(discoverPlan(SIGN_UP_VIEW, { patterns: [login, ANY_VIEW], rules: RULES })).toMatchObject({ kind: "question", reason: "no-match" });
  });

  it("never plans from an entry every view gets alone", () => {
    expect(universalPatterns(PATTERNS).map((pattern) => pattern.id)).toEqual(["pattern.views.any-view"]);
    expect(discoverPlan(SIGN_UP_VIEW, { patterns: [ANY_VIEW], rules: RULES })).toMatchObject({ kind: "question", reason: "no-match" });
  });
});

describe("planFromEntries", () => {
  it("plans the given entries with no classification, as discoverPlan does once it has matched one", () => {
    const discovered = discoverPlan(SIGN_UP_VIEW, { patterns: PATTERNS, rules: RULES });
    if (discovered.kind !== "plan") throw new Error(`expected a plan, got ${discovered.kind}`);
    const matched = PATTERNS.find((pattern) => pattern.id === discovered.pattern)!;
    const entries = [matched, ...universalPatterns(PATTERNS).filter((pattern) => pattern.id !== matched.id)];
    expect(planFromEntries(SIGN_UP_VIEW, entries, { rules: RULES, classification: { pattern: discovered.pattern, confidence: discovered.confidence } })).toEqual(discovered);
  });

  it("gives a view discovery asks about the flows of the entries every view gets", () => {
    expect(discoverPlan(NOT_A_FORM_VIEW, { patterns: PATTERNS, rules: RULES })).toMatchObject({ kind: "question", reason: "not-a-form" });
    const planned = planFromEntries(NOT_A_FORM_VIEW, universalPatterns(PATTERNS), { rules: RULES, classification: { pattern: "pattern.views.any-view", confidence: 0 } });
    if (planned.kind !== "plan") throw new Error(`expected a plan, got ${planned.kind}`);
    expect(planned.plan.target).toMatchObject({ classification: "pattern.views.any-view", confidence: 0 });
    // Its one button is taken for the submit control, so no dialog opener.
    expect(planned.plan.flows.map((flow) => flow.id)).toEqual(["initial-state", "initial-state-media", "keyboard-traversal"]);
  });
});

describe("page text and models", () => {
  it("discovery imports no model, judge or SDK, so no page text reaches one", () => {
    const src = join(ROOT, "packages", "discovery", "src");
    const imports = readdirSync(src)
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [...readFileSync(join(src, file), "utf8").matchAll(/^import\s+(?:type\s+)?([\s\S]*?)\s+from\s+"([^"]+)";/gm)].map((match) => ({ file, names: match[1]!, from: match[2]! })));
    expect(imports.length).toBeGreaterThan(0);
    for (const { file, names, from } of imports) {
      expect(from, file).not.toMatch(/anthropic|model|judge|cassette/i);
      expect(names, `${file} from ${from}`).not.toMatch(/\b(model|judge|Model)\w*/);
    }
    const manifest = JSON.parse(readFileSync(join(ROOT, "packages", "discovery", "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(Object.keys(manifest.dependencies).some((name) => /anthropic|openai/i.test(name))).toBe(false);
  });
});
