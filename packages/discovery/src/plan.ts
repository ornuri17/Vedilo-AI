// The plan builder (brief, discovery steps 3 to 5; decision 0045). From a view's snapshot alone,
// discoverPlan classifies the view, lists the intents of the matched pattern entry and of the
// entries every view gets, keeps those whose `requires` hold on the view's facts and builds them
// into flows with the same view.ts targets, caps and budgets as the reference planner. Every
// expectation is bound to `rules.latest(id)` for an id an entry names: nothing is invented, and an
// id the registry lacks stops the build with a reason. The plan is validated before it is
// returned, so the caller gets a valid plan, a question or a reason, never a partial plan. No
// model is called, so no page text reaches one.

import { resolveTarget } from "@vedilo/capture";
import type { PatternEntry, PatternIntent, RuleRegistry, ViewFact } from "@vedilo/kb";
import {
  DEFAULT_PLAN_LIMITS,
  validatePlan,
  type Expectation,
  type Plan,
  type PlanFlow,
  type PlanLimits,
  type PlanStep,
  type Scenario,
  type TargetRef,
  type A11ySnapshot,
  type ValidPlan,
} from "@vedilo/shared";
import { classify, type Classification, type ClassifyOptions } from "./classify.ts";
import { missingFacts, viewFacts, type ViewFacts } from "./facts.ts";

/** Settle budgets, the reference planner's (and the milestone 2 harness's) defaults. */
export const SETTLE_MS = 1500;
export const RETRY_MS = 4000;
/** The reference planner's caps on pointer-activation and dialog flows. */
export const MAX_POINTER_CANDIDATES = 10;
export const MAX_DIALOG_OPENERS = 12;

export interface DiscoverOptions extends ClassifyOptions {
  patterns: readonly PatternEntry[];
  rules: RuleRegistry;
  /** Defaults to `discovery:<snapshot.takenAt>`. */
  planId?: string;
  /** Defaults to the snapshot's URL. */
  url?: string;
  /** Defaults to the snapshot's time. */
  createdAt?: string;
  maxPointerCandidates?: number;
  maxDialogOpeners?: number;
  limits?: PlanLimits;
}

/** An intent that is in the plan: the entry it came from and the flows it gave. */
export interface PlannedIntent {
  pattern: string;
  scenario: Scenario;
  flows: string[];
}

/**
 * An intent left out of the plan, and why: the view lacks facts it requires (`missing`); for
 * next-step, which runs as the valid submit's next view, no valid-submit flow is planned to carry
 * it (`needsScenario`); or its requires hold but the view has nothing it can act on (`noTargets`),
 * such as dialog openers that don't resolve to one element, no pointer candidates, no fields to
 * fill, or neither fields nor a submit control to submit. Every intent of the entries used is in
 * either `intents` or `skipped`, so nothing is left out in silence.
 */
export interface SkippedIntent {
  pattern: string;
  scenario: Scenario;
  missing: ViewFact[];
  needsScenario?: Scenario;
  noTargets?: true;
}

function describeSkip(skip: SkippedIntent): string {
  const why = skip.missing.length > 0 ? `missing ${skip.missing.join(", ")}` : skip.needsScenario ? `needs ${skip.needsScenario}` : "no targets on the view";
  return `${skip.pattern}: ${skip.scenario}: ${why}`;
}

export type DiscoveryReasonCode = "unknown-rule" | "no-flows" | "invalid-plan";

export type Discovery =
  | { kind: "plan"; plan: ValidPlan; pattern: string; confidence: number; intents: PlannedIntent[]; skipped: SkippedIntent[] }
  | Extract<Classification, { kind: "question" }>
  | { kind: "reason"; code: DiscoveryReasonCode; reason: string; issues: string[] };

/**
 * The entries every view gets: active ones with no positive signal (such as views/any-view.md).
 * classify never names them, so their intents join the matched entry's.
 */
export function universalPatterns(patterns: readonly PatternEntry[]): PatternEntry[] {
  return patterns.filter((entry) => entry.status === "active" && !entry.signals.some((signal) => signal.weight > 0));
}

/** An intent with the entry that named it. */
interface SourcedIntent {
  pattern: string;
  intent: PatternIntent;
}

export function discoverPlan(snapshot: A11ySnapshot, options: DiscoverOptions): Discovery {
  const facts = viewFacts(snapshot);
  const classification = classify(facts, options.patterns, options);
  if (classification.kind === "question") return classification;

  const matched = options.patterns.find((entry) => entry.id === classification.pattern)!;
  // The matched entry first, so its goal names a scenario two entries share; then the universal
  // entries in id order.
  const entries = [matched, ...universalPatterns(options.patterns).filter((entry) => entry.id !== matched.id).sort((a, b) => a.id.localeCompare(b.id))];
  return planFromEntries(snapshot, entries, { ...options, classification: { pattern: classification.pattern, confidence: classification.confidence } }, facts);
}

export interface EntryPlanOptions extends Omit<DiscoverOptions, "patterns" | keyof ClassifyOptions> {
  /** What the plan's target names: the matched entry and its confidence, or an entry the caller chose and 0. */
  classification: { pattern: string; confidence: number };
}

/**
 * The plan of the given entries' intents for the view: discoverPlan's build once it has matched an
 * entry, with no classification of its own. A caller that plans without a match (a site run's
 * any-view flows, decision 0060) names the entries and what the plan's target says it is. A valid
 * plan or a reason, never a question.
 */
export function planFromEntries(
  snapshot: A11ySnapshot,
  entries: readonly PatternEntry[],
  options: EntryPlanOptions,
  facts: ViewFacts = viewFacts(snapshot),
): Exclude<Discovery, { kind: "question" }> {
  const unknown = entries.flatMap((entry) => entry.intents.flatMap((intent) => intent.rules.filter((id) => !options.rules.latest(id)).map((id) => `${entry.id}: ${intent.scenario}: ${id}`)));
  if (unknown.length > 0) {
    return { kind: "reason", code: "unknown-rule", reason: "A pattern entry names a rule the registry doesn't have, so its expectations can't be bound.", issues: unknown };
  }

  const held: SourcedIntent[] = [];
  const skipped: SkippedIntent[] = [];
  for (const entry of entries) {
    for (const intent of entry.intents) {
      const missing = missingFacts(facts, intent.requires);
      if (missing.length > 0) skipped.push({ pattern: entry.id, scenario: intent.scenario, missing });
      else held.push({ pattern: entry.id, intent });
    }
  }

  const built = buildFlows(snapshot, facts, held, options);
  const intents: PlannedIntent[] = [];
  for (const { pattern, intent } of held) {
    const flows = built.flowsBy.get(`${pattern}\n${intent.scenario}`) ?? [];
    if (flows.length > 0) intents.push({ pattern, scenario: intent.scenario, flows });
    // next-step gives no flow only when no valid submit is planned to carry it.
    else if (intent.scenario === "next-step") skipped.push({ pattern, scenario: "next-step", missing: [], needsScenario: "valid-submit" });
    else skipped.push({ pattern, scenario: intent.scenario, missing: [], noTargets: true });
  }
  if (built.flows.length === 0) {
    return { kind: "reason", code: "no-flows", reason: "No intent of the matched pattern can be planned on this view.", issues: skipped.map(describeSkip) };
  }

  const classification = options.classification;
  const plan: Plan = {
    format: "ally-ai.plan/v1",
    planId: options.planId ?? `discovery:${snapshot.takenAt}`,
    target: { url: options.url ?? snapshot.url, classification: classification.pattern, confidence: classification.confidence },
    source: "discovery",
    createdAt: options.createdAt ?? snapshot.takenAt,
    flows: built.flows,
  };
  const checked = checkDiscoveredPlan(plan, snapshot, { facts, rules: options.rules, requires: built.requires, sources: expectationSources(held), limits: options.limits });
  if (!checked.ok) return { kind: "reason", code: "invalid-plan", reason: "The plan built for this view did not pass validation, so none is proposed.", issues: checked.issues };

  return { kind: "plan", plan: checked.value, pattern: classification.pattern, confidence: classification.confidence, intents, skipped };
}

/**
 * The expectation sources the given intents allow: `<entry id>.<scenario>` to the rule ids that
 * intent names. An entry with two intents for one scenario allows the rules of both.
 */
export function expectationSources(intents: readonly { pattern: string; intent: PatternIntent }[]): Map<string, Set<string>> {
  const sources = new Map<string, Set<string>>();
  for (const { pattern, intent } of intents) {
    const source = `${pattern}.${intent.scenario}`;
    sources.set(source, new Set([...(sources.get(source) ?? []), ...intent.rules]));
  }
  return sources;
}

interface BuiltFlows {
  flows: PlanFlow[];
  /** Each flow's requires: the union of the requires of the intents that gave it. */
  requires: Map<string, ViewFact[]>;
  /** `<pattern>\n<scenario>` to the flow ids that intent contributed to. */
  flowsBy: Map<string, string[]>;
}

/**
 * The flows, in the reference planner's order and with its ids, steps, targets and caps. Each
 * scenario is planned once, with the expectations of every held intent that names it (deduplicated
 * by rule and criterion, the first intent winning), and only when at least one does.
 */
function buildFlows(snapshot: A11ySnapshot, facts: ViewFacts, held: readonly SourcedIntent[], options: Pick<DiscoverOptions, "rules" | "maxPointerCandidates" | "maxDialogOpeners">): BuiltFlows {
  const { rules, maxPointerCandidates = MAX_POINTER_CANDIDATES, maxDialogOpeners = MAX_DIALOG_OPENERS } = options;
  const byScenario = (scenario: Scenario) => held.filter(({ intent }) => intent.scenario === scenario);
  const requires = new Map<string, ViewFact[]>();
  const flowsBy = new Map<string, string[]>();

  const expectFor = (scenario: Scenario): Expectation[] => {
    const seen = new Set<string>();
    return byScenario(scenario).flatMap(({ pattern, intent }) =>
      intent.rules.flatMap((id) => {
        const rule = rules.latest(id)!;
        return rule.wcag.flatMap((wcag) => {
          const key = `${id}\n${wcag}`;
          if (seen.has(key)) return [];
          seen.add(key);
          return [{ rule: { id, version: rule.version }, wcag, source: `${pattern}.${scenario}` }];
        });
      }),
    );
  };
  const goalFor = (scenario: Scenario) => byScenario(scenario)[0]!.intent.goal;
  const step = (id: string, scenario: Scenario, fields: Omit<PlanStep, "id" | "pre" | "post" | "settleBudgetMs" | "retryBudgetMs" | "expect"> & Partial<PlanStep>): PlanStep => ({
    id,
    pre: [],
    post: [],
    settleBudgetMs: SETTLE_MS,
    retryBudgetMs: RETRY_MS,
    expect: expectFor(scenario),
    ...fields,
  });

  const flows: PlanFlow[] = [];
  const add = (id: string, scenario: Scenario, steps: PlanStep[], extra: Partial<PlanFlow> = {}, also: Scenario[] = []) => {
    flows.push({ id, scenario, goal: goalFor(scenario), dependsOn: [], allowedSensitiveActions: [], stop: { kind: "all-steps" }, steps, ...extra });
    const contributing = [...byScenario(scenario), ...also.flatMap(byScenario)];
    requires.set(id, [...new Set(contributing.flatMap(({ intent }) => intent.requires))]);
    for (const { pattern, intent } of contributing) {
      const key = `${pattern}\n${intent.scenario}`;
      flowsBy.set(key, [...(flowsBy.get(key) ?? []), id]);
    }
  };
  const planned = (scenario: Scenario) => byScenario(scenario).length > 0;
  const hasFields = facts.fields.length > 0;

  // initial-state: the view as loaded, then the hover-content probe (1.4.13), then the flash-record
  // probe (2.3.1), then the view-facts probe, whose media and meta refresh facts 1.2.1 to 1.2.5 and
  // 2.2.1 are judged from, and its title, language, media state, in-page links and control labels
  // 2.4.2, 3.1.1, 1.4.2, 2.4.1 and 2.5.3, and its colours and control boxes 1.4.3, 1.4.11 and 2.5.8,
  // then the clock-advance probe (2.2.1), then the reflow probe at 320 px
  // (1.4.10) and the orientation probe (1.3.4), then the text-resize probe at 200% zoom (1.4.4) and
  // the text-spacing probe (1.4.12). The media get a flow of their own on a fresh page, with the
  // flow's own wall budget (decision 286-speech-flow-budget): the speech-check probe plays each
  // audio and video element by keyboard and transcribes its speech, and the media-frames probe
  // samples each video's frames over that speech (1.2.1 to 1.2.5). Then each element presented as a control without a control's
  // role, activated with the pointer on a fresh page.
  if (planned("initial-state")) {
    add("initial-state", "initial-state", [
      step("s1", "initial-state", { intent: "Read the view and its reading order", action: { type: "probe", probe: "browse-walk" }, risk: "read" }),
      step("s2", "initial-state", { intent: "Hover and Tab onto elements, and test content that appears", action: { type: "probe", probe: "hover-content" }, risk: "read" }),
      step("s3", "initial-state", { intent: "Record the view for flashes", action: { type: "probe", probe: "flash-record" }, risk: "read" }),
      step("s4", "initial-state", { intent: "Read the view's facts: its title, language, media, links, colours and controls", action: { type: "probe", probe: "view-facts" }, risk: "read" }),
      step("s5", "initial-state", { intent: "Load the page again with a fake clock and move its own timers forward", action: { type: "probe", probe: "clock-advance" }, risk: "read" }),
      step("s6", "initial-state", { intent: "Put the page at 320 pixels wide and compare it with its own layout", action: { type: "probe", probe: "reflow" }, risk: "read" }),
      step("s7", "initial-state", { intent: "Put the page in the other orientation and compare it with its own", action: { type: "probe", probe: "orientation" }, risk: "read" }),
      step("s8", "initial-state", { intent: "Put the page at 200% zoom and compare its text with its own layout", action: { type: "probe", probe: "text-resize" }, risk: "read" }),
      step("s9", "initial-state", { intent: "Apply the 1.4.12 text spacing and compare the page's text with its own layout", action: { type: "probe", probe: "text-spacing" }, risk: "read" }),
    ]);
    add("initial-state-media", "initial-state", [
      step("s1", "initial-state", { intent: "Play each audio and video element by keyboard and transcribe its speech", action: { type: "probe", probe: "speech-check" }, risk: "read" }),
      step("s2", "initial-state", { intent: "Sample still frames of each video over its speech", action: { type: "probe", probe: "media-frames" }, risk: "read" }),
    ]);
    facts.roleExposedCandidates.slice(0, maxPointerCandidates).forEach((target, index) => {
      add(`initial-state-pointer-${index + 1}`, "initial-state", [
        step("s1", "initial-state", {
          intent: "Activate the element with the pointer and record what changes",
          target,
          action: { type: "probe", probe: "pointer-activation" },
          risk: "submit",
          pre: [{ kind: "target-resolves", target }],
        }),
      ]);
    });
  }

  // keyboard-traversal: the tab sequence, which also watches for a change of context when focus lands
  // on a stop (3.2.1), then the keys of each widget the widget-keys probe finds.
  if (planned("keyboard-traversal")) {
    add("keyboard-traversal", "keyboard-traversal", [
      step("s1", "keyboard-traversal", { intent: "Tab through every focusable element until focus cycles", action: { type: "probe", probe: "tab-sequence" }, risk: "read" }),
      step("s2", "keyboard-traversal", { intent: "Reach each widget with Tab and press only navigation keys in it", action: { type: "probe", probe: "widget-keys" }, risk: "read" }),
    ]);
  }

  if (planned("fill-form") && hasFields) {
    // The fields filled by keyboard, then each select, radio group and checkbox changed with one key
    // and put back (3.2.2), last, because a change that loads a new document ends the flow.
    add("fill-form", "fill-form", [
      step("s1", "fill-form", { intent: "Fill the form by keyboard, probing paste on secret fields", action: { type: "fill-view", variant: "valid", pasteProbe: true }, risk: "type" }),
      step("s2", "fill-form", { intent: "Change each select, radio group and checkbox by keyboard and put it back", action: { type: "probe", probe: "input-change" }, risk: "submit" }),
    ]);
  }

  // Submits, whenever the view has fields or a submit control, as in the reference planner. With
  // fields and no control, the executor reports target_not_found: the form can't be submitted.
  if (facts.submit !== undefined || hasFields) {
    const submit = (id: string, scenario: Scenario, intent: string) => step(id, scenario, { intent, action: { type: "submit-view" }, risk: "submit", pointerFallback: true });
    if (planned("empty-submit")) add("empty-submit", "empty-submit", [submit("s1", "empty-submit", "Submit the form with every field empty")]);
    if (planned("invalid-submit") && hasFields) {
      add("invalid-submit", "invalid-submit", [
        step("s1", "invalid-submit", { intent: "Fill the form with malformed values", action: { type: "fill-view", variant: "invalid" }, risk: "type" }),
        submit("s2", "invalid-submit", "Submit the form with malformed values"),
      ]);
    }
    if (planned("valid-submit")) {
      // A valid submit that replaces the fields moves to the next step of the form; the next-step
      // intent, when it holds, fills and submits each one until the form stops asking.
      const nextStep = planned("next-step");
      add(
        "valid-submit",
        "valid-submit",
        [
          ...(hasFields ? [step("s1", "valid-submit", { intent: "Fill the form with valid values", action: { type: "fill-view", variant: "valid" }, risk: "type" })] : []),
          submit(hasFields ? "s2" : "s1", "valid-submit", "Submit the form with valid values"),
        ],
        nextStep
          ? {
              onNewView: [
                step("n1", "next-step", { intent: "Fill the next step's fields with valid values", action: { type: "fill-view", variant: "valid" }, risk: "type" }),
                submit("n2", "next-step", "Submit the next step"),
              ],
            }
          : {},
        nextStep ? ["next-step"] : [],
      );
    }
  }

  // open-dialog: each other button that resolves uniquely, activated by keyboard on a fresh page;
  // when it opens a dialog, the trap probe runs inside it. Then each one again, on a fresh page of
  // its own, with the dialog-focus probe (decision #161).
  if (planned("open-dialog")) {
    const openers = facts.dialogOpeners.filter((target) => resolveTarget(snapshot, target).ok).slice(0, maxDialogOpeners);
    openers.forEach((target, index) => {
      add(`open-dialog-${index + 1}`, "open-dialog", [
        step("s1", "open-dialog", {
          intent: "Activate the button by keyboard and, if a dialog opens, try to leave it",
          target,
          action: { type: "probe", probe: "trap" },
          risk: "submit",
          pre: [{ kind: "target-resolves", target }],
        }),
      ]);
    });
    openers.forEach((target, index) => {
      add(`dialog-focus-${index + 1}`, "open-dialog", [
        step("s1", "open-dialog", {
          intent: "Open the dialog by keyboard and check where focus goes, then close it with Escape",
          target,
          action: { type: "probe", probe: "dialog-focus" },
          risk: "submit",
          pre: [{ kind: "target-resolves", target }],
        }),
      ]);
    });
  }

  return { flows, requires, flowsBy };
}

export interface DiscoveredPlanContext {
  facts: ViewFacts;
  rules: RuleRegistry;
  /** Each flow's requires; a flow that isn't listed fails the preconditions check. */
  requires: ReadonlyMap<string, readonly ViewFact[]>;
  /** The sources an expectation may name, each with the rule ids its intent names (`expectationSources`). */
  sources: ReadonlyMap<string, ReadonlySet<string>>;
  limits?: PlanLimits | undefined;
}

export type DiscoveredPlanCheck = { ok: true; value: ValidPlan } | { ok: false; issues: string[] };

/**
 * The checks a discovered plan passes before anyone sees it (brief, discovery step 5): the plan
 * schema, rules, risk policy and every flow's stop condition (`validatePlan`), then, on the view it
 * was built from, that every target resolves to exactly one element, every flow's preconditions
 * hold and it needs no cleanup, and every expectation comes from an intent of the entries used and
 * names a rule that intent names. "Cleanup set"
 * holds when no flow allows a sensitive action: each flow runs in a fresh browser context, so a
 * flow that could leave state behind (an account change) would need a cleanup path the customer
 * agreed to, and v1 has none.
 */
export function checkDiscoveredPlan(plan: Plan, snapshot: A11ySnapshot, context: DiscoveredPlanContext): DiscoveredPlanCheck {
  const validation = validatePlan(plan, context.rules, context.limits ?? DEFAULT_PLAN_LIMITS);
  if (!validation.ok) return { ok: false, issues: validation.issues.map((issue) => `${issue.code} at ${issue.path}: ${issue.message}`) };

  const issues: string[] = [];
  if (plan.source !== "discovery") issues.push(`source: is ${plan.source}, not discovery`);
  plan.flows.forEach((flow, f) => {
    const at = `flows.${f}`;
    if (flow.allowedSensitiveActions.length > 0) {
      issues.push(`NO_CLEANUP at ${at}.allowedSensitiveActions: flow ${flow.id} allows ${flow.allowedSensitiveActions.join(", ")}, which needs a cleanup path discovery can't set`);
    }
    const requires = context.requires.get(flow.id);
    if (!requires) issues.push(`PRECONDITION at ${at}: flow ${flow.id} comes from no intent`);
    else {
      const missing = missingFacts(context.facts, requires);
      if (missing.length > 0) issues.push(`PRECONDITION at ${at}: flow ${flow.id} requires ${missing.join(", ")}, which the view lacks`);
    }
    const steps = [...flow.steps.map((step, s) => ({ step, path: `${at}.steps.${s}` })), ...(flow.onNewView ?? []).map((step, s) => ({ step, path: `${at}.onNewView.${s}` }))];
    for (const { step, path } of steps) {
      const targets: { path: string; target: TargetRef }[] = [];
      if (step.target) targets.push({ path: `${path}.target`, target: step.target });
      step.pre.forEach((condition, c) => {
        if (condition.kind === "target-resolves") targets.push({ path: `${path}.pre.${c}.target`, target: condition.target });
      });
      for (const { path: targetPath, target } of targets) {
        const resolution = resolveTarget(snapshot, target);
        if (!resolution.ok) issues.push(`TARGET_NOT_UNIQUE at ${targetPath}: a ${target.role} target ${resolution.reason === "ambiguous_target" ? `matches ${resolution.matches.length} elements` : `is ${resolution.reason}`}`);
      }
      step.expect.forEach((expectation, e) => {
        const allowed = context.sources.get(expectation.source);
        if (!allowed) issues.push(`EXPECTATION_SOURCE at ${path}.expect.${e}.source: ${expectation.source} is not an intent of the entries used`);
        else if (!allowed.has(expectation.rule.id)) issues.push(`EXPECTATION_SOURCE at ${path}.expect.${e}.rule: ${expectation.source} names no ${expectation.rule.id}`);
      });
    }
  });
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: validation.value };
}
