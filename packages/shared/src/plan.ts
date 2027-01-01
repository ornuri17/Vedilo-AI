// The plan schema (docs/plans/milestone-3-plan.md, section 1; architecture brief, "Plan schema").
// A plan is the executor's script. It says where and when to act, never what counts as a failure:
// every expectation names a versioned rule in kb/rules, and only judgment applies it.

import { createHash } from "node:crypto";
import { z } from "zod";
import type { RuleLookup } from "./rule.ts";
import { SCENARIOS } from "./scenarios.ts";
import type { TargetRef } from "./observation.ts";
import type { ValidationIssue } from "./validate.ts";

/** Action-risk classes, weakest first. */
export const RISK_CLASSES = ["read", "type", "submit", "account_change", "outbound_message", "delete", "pay"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];
/** Allowed in every approved flow: reading, typing and submitting the approved form. */
export const DEFAULT_RISKS: readonly RiskClass[] = ["read", "type", "submit"];
/** Never allowed during the POC, whatever a plan says (docs/poc-spec.md, "Security limits"). */
export const NEVER_RISKS: readonly RiskClass[] = ["delete", "pay"];

export function riskRank(risk: RiskClass): number {
  return RISK_CLASSES.indexOf(risk);
}
/** The stricter of two risk classes. */
export function stricterRisk(a: RiskClass, b: RiskClass): RiskClass {
  return riskRank(a) >= riskRank(b) ? a : b;
}

/**
 * The least risk an action carries, whatever the plan declares: typing is `type`, and anything that
 * activates a control can submit a form. The executor takes the stricter of this, the declared
 * class and the class inferred from the control's name; validatePlan rejects a step declared below it.
 */
export function actionRiskFloor(action: PlanAction): RiskClass {
  switch (action.type) {
    case "type":
    case "fill-view":
      return "type";
    case "submit-view":
    case "keyboard":
    case "pointer":
      return "submit";
    case "probe":
      return activatesTarget(action.probe) || SUBMIT_RISK_PROBES.includes(action.probe) ? "submit" : action.probe === "paste" ? "type" : "read";
  }
}

/**
 * The probes a plan step can run: the milestone 2 ones; hover-content, which moves the pointer onto
 * candidates and Tabs through the page to test content that appears on hover or focus (1.4.13);
 * widget-keys, which reaches tab lists, menu buttons, comboboxes and listboxes with Tab and presses
 * only navigation keys in them; and dialog-focus, which opens a dialog from its target by keyboard,
 * then presses Escape, and records where focus went each time (decision 0059); and view-facts, which
 * reads the page's title, language, media and in-page links and sends no input (decision #93); and
 * flash-record, which records the view's frames for up to 10 s and counts its flashes (2.3.1,
 * decision #102), also with no input; and reflow and orientation, which put the page in the
 * small-320 run state or in the other orientation, compare it with the run's own layout, and put it
 * back (1.4.10 and 1.3.4, decision #143), also with no input; and clock-advance, which loads the
 * page again in a context of its own with a fake clock and fast-forwards its timers, to 20 h at most
 * (2.2.1, decision #103), with no input and without touching the page under test; and text-resize
 * and text-spacing, which put the page in the zoom-200 or text-spacing run state, find the text
 * clipped or overlapping there and not in the run's own layout, and put it back (1.4.4 and 1.4.12,
 * decision #144), also with no input; and input-change, which changes each select, radio group and
 * checkbox with one key, records any change of context, and puts each value back by keyboard
 * (3.2.2, decision #96). A change may submit a form, so it carries submit risk.
 *
 * The wave 2 probes (decision #190) are named now, and each card builds its own; until then each
 * throws, and the flow ends in environment_error. motion-watch watches what moves or updates by
 * itself for 5.5 s (2.2.2), with no input, so it is a read. character-keys presses single character
 * keys with focus on the body (2.1.4), and device-motion sets the browser's emulated device motion
 * and orientation (2.5.4): either can set off one of the page's actions, so both carry submit risk.
 * pointer-cancel presses the pointer down on its target and moves off before release (2.5.2), so it
 * needs a target and carries submit risk too.
 *
 * speech-check (decision #275) plays each audio and video element of the view with Space on its own
 * controls or on a button named "Play" near it, and transcribes the audio the browser already
 * received, so it only starts media: a read. media-frames (decision #285) pauses each video element of
 * the view, seeks it to sample times and draws its picture, then puts it back: no input, a read.
 */
export const PROBES = ["tab-sequence", "trap", "paste", "pointer-activation", "browse-walk", "hover-content", "widget-keys", "dialog-focus", "view-facts", "flash-record", "reflow", "orientation", "clock-advance", "text-resize", "text-spacing", "input-change", "motion-watch", "character-keys", "pointer-cancel", "device-motion", "speech-check", "media-frames"] as const;
export type ProbeName = (typeof PROBES)[number];

/** Probes that activate the step's target (a click, or Enter on it): they need a target and carry submit risk. */
const TARGET_ACTIVATING_PROBES: readonly ProbeName[] = ["pointer-activation", "trap", "dialog-focus", "pointer-cancel"];

/** Probes that send input to the whole view rather than a target, and carry submit risk: the input may submit a form or set off one of the page's actions. */
const SUBMIT_RISK_PROBES: readonly ProbeName[] = ["input-change", "character-keys", "device-motion"];

export function activatesTarget(probe: ProbeName): boolean {
  return TARGET_ACTIVATING_PROBES.includes(probe);
}

export type ValueSource =
  | { generated: { purpose: string; variant: "valid" | "invalid" | "empty" } }
  | { secretRef: string };

export type PlanAction =
  | { type: "keyboard"; keys: string[] }
  | { type: "type"; value: ValueSource }
  | { type: "pointer" }
  | { type: "probe"; probe: ProbeName }
  /**
   * View-level actions, for views that only exist after an earlier step (a later step of a
   * multi-step form). Their targets are found on the live view by generic discovery, must resolve
   * uniquely like any target, and are recorded in the trace. Values come by purpose.
   */
  | { type: "fill-view"; variant: "valid" | "invalid"; pasteProbe?: boolean }
  | { type: "submit-view" };

/** The closed vocabulary of pre- and postconditions, each decided in code over snapshots. */
export type Condition =
  | { kind: "target-resolves"; target: TargetRef }
  | { kind: "focus-on"; target: TargetRef }
  | { kind: "view-has"; target: TargetRef }
  | { kind: "value-set"; target: TargetRef }
  | { kind: "fields-replaced" }
  | { kind: "dialog-open" }
  | { kind: "same-origin" };

export type StopCondition =
  | { kind: "all-steps" }
  | { kind: "after-step"; step: string }
  | { kind: "no-fields" }
  | { kind: "dialog-open" };

export interface Expectation {
  rule: { id: string; version: number };
  wcag: string;
  target?: TargetRef;
  /** The knowledge base entry the expectation came from, for outcome tracking. */
  source: string;
}

export interface PlanStep {
  id: string;
  intent: string;
  target?: TargetRef;
  action: PlanAction;
  risk: RiskClass;
  pre: Condition[];
  post: Condition[];
  settleBudgetMs: number;
  retryBudgetMs?: number;
  /** Use the pointer when focus can't reach the target by keyboard. The observation records it. */
  pointerFallback?: boolean;
  expect: Expectation[];
}

export interface PlanFlow {
  id: string;
  scenario: (typeof SCENARIOS)[number];
  goal: string;
  dependsOn: string[];
  allowedSensitiveActions: RiskClass[];
  stop: StopCondition;
  steps: PlanStep[];
  /**
   * Steps run each time a step replaces the view's fields with new ones (the next step of a
   * multi-step form), until the flow's stop condition, a budget or the loop guard ends it.
   */
  onNewView?: PlanStep[];
}

export interface Plan {
  format: "ally-ai.plan/v1";
  planId: string;
  target: { url: string; classification: string; confidence: number };
  source: "reference-planner" | "discovery";
  createdAt: string;
  flows: PlanFlow[];
}

/** One plan target as it resolved on the initial view when the plan was approved. */
export interface FingerprintEntry {
  target: TargetRef;
  key: string;
}

export interface PlanApproval {
  planHash: string;
  kind: "customer" | "fixture";
  approvedBy: string;
  approvedAt: string;
  fingerprint: FingerprintEntry[];
}

const nonEmpty = z.string().refine((value) => value.trim().length > 0, "must not be empty");
const targetSchema = z.strictObject({ role: nonEmpty, name: z.string(), text: z.string().optional() });
const riskSchema = z.enum(RISK_CLASSES);

const valueSourceSchema = z.union([
  z.strictObject({
    generated: z.strictObject({ purpose: z.string().regex(/^[a-z][a-z-]*$/), variant: z.enum(["valid", "invalid", "empty"]) }),
  }),
  z.strictObject({ secretRef: z.string().regex(/^secret:[A-Za-z0-9._/-]+$/) }),
]);

const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("keyboard"), keys: z.array(nonEmpty).min(1) }),
  z.strictObject({ type: z.literal("type"), value: valueSourceSchema }),
  z.strictObject({ type: z.literal("pointer") }),
  z.strictObject({ type: z.literal("probe"), probe: z.enum(PROBES) }),
  z.strictObject({ type: z.literal("fill-view"), variant: z.enum(["valid", "invalid"]), pasteProbe: z.boolean().optional() }),
  z.strictObject({ type: z.literal("submit-view") }),
]);

const conditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("target-resolves"), target: targetSchema }),
  z.strictObject({ kind: z.literal("focus-on"), target: targetSchema }),
  z.strictObject({ kind: z.literal("view-has"), target: targetSchema }),
  z.strictObject({ kind: z.literal("value-set"), target: targetSchema }),
  z.strictObject({ kind: z.literal("fields-replaced") }),
  z.strictObject({ kind: z.literal("dialog-open") }),
  z.strictObject({ kind: z.literal("same-origin") }),
]);

const stopSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("all-steps") }),
  z.strictObject({ kind: z.literal("after-step"), step: nonEmpty }),
  z.strictObject({ kind: z.literal("no-fields") }),
  z.strictObject({ kind: z.literal("dialog-open") }),
]);

const expectationSchema = z.strictObject({
  rule: z.strictObject({ id: z.string().regex(/^rule\./), version: z.number().int().positive() }),
  wcag: nonEmpty,
  target: targetSchema.optional(),
  source: nonEmpty,
});

const stepSchema = z.strictObject({
  id: nonEmpty,
  intent: nonEmpty,
  target: targetSchema.optional(),
  action: actionSchema,
  risk: riskSchema,
  pre: z.array(conditionSchema),
  post: z.array(conditionSchema),
  settleBudgetMs: z.number().int().positive(),
  retryBudgetMs: z.number().int().positive().optional(),
  pointerFallback: z.boolean().optional(),
  expect: z.array(expectationSchema),
});

const flowSchema = z.strictObject({
  id: nonEmpty,
  scenario: z.enum(SCENARIOS),
  goal: nonEmpty,
  dependsOn: z.array(nonEmpty),
  allowedSensitiveActions: z.array(riskSchema),
  stop: stopSchema.optional(),
  steps: z.array(stepSchema).min(1),
  onNewView: z.array(stepSchema).min(1).optional(),
});

export const planSchema = z.strictObject({
  format: z.literal("ally-ai.plan/v1"),
  planId: nonEmpty,
  target: z.strictObject({ url: nonEmpty, classification: nonEmpty, confidence: z.number().min(0).max(1) }),
  source: z.enum(["reference-planner", "discovery"]),
  createdAt: nonEmpty,
  flows: z.array(flowSchema).min(1),
});

export const planApprovalSchema = z.strictObject({
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
  kind: z.enum(["customer", "fixture"]),
  approvedBy: nonEmpty,
  approvedAt: nonEmpty,
  fingerprint: z.array(z.strictObject({ target: targetSchema, key: nonEmpty })),
});

export type PlanIssueCode =
  | "SCHEMA"
  | "DUPLICATE_ID"
  | "UNKNOWN_DEPENDENCY"
  | "DEPENDENCY_CYCLE"
  | "UNKNOWN_RULE_VERSION"
  | "WCAG_NOT_IN_RULE"
  | "RISK_NOT_ALLOWED"
  | "RISK_NEVER_ALLOWED"
  | "RISK_BELOW_ACTION"
  | "LITERAL_SECRET"
  | "NO_STOP_CONDITION"
  | "UNKNOWN_STOP_STEP"
  | "SELECTOR_IN_TARGET"
  | "TARGET_REQUIRED"
  | "PLAN_TOO_LARGE";

export interface PlanIssue extends Omit<ValidationIssue, "code"> {
  code: PlanIssueCode;
}

declare const validPlanBrand: unique symbol;
/** A plan that passed validatePlan. The executor only runs these. */
export type ValidPlan = Plan & { readonly [validPlanBrand]: true };

export interface PlanLimits {
  maxFlows: number;
  maxStepsPerFlow: number;
}
export const DEFAULT_PLAN_LIMITS: PlanLimits = { maxFlows: 40, maxStepsPerFlow: 20 };

/**
 * A target name that reads as a CSS or XPath selector. Targets are role and accessible name only,
 * so a plan that smuggles a selector in is rejected. Deliberately narrow: real accessible names
 * rarely look like these.
 */
const SELECTOR_PATTERN = /^(css=|xpath=|\/\/|\.\/)|^[#.][A-Za-z_][\w-]*$|\[[\w-]+([~|^$*]?=)[^\]]*\]|::?nth-|\s>>\s|^\w+\s*>\s*\w+$/;
export function looksLikeSelector(text: string): boolean {
  return SELECTOR_PATTERN.test(text.trim());
}

/** Text that a plan should never carry literally: an email address or a run of six or more digits. */
const SECRET_PATTERN = /[^\s@]+@[^\s@]+\.[^\s@]+|\d{6,}/;

/** Canonical JSON (sorted keys) hashed with SHA-256: what an approval binds to. */
export function planHash(plan: Plan): string {
  return createHash("sha256").update(canonicalJson(plan)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function strings(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof value === "string") out.push({ path, text: value });
  else if (Array.isArray(value)) value.forEach((entry, index) => strings(entry, `${path}.${index}`, out));
  else if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) strings(entry, path ? `${path}.${key}` : key, out);
  }
}

/** Validates a plan against its schema, the rules it cites and the risk policy. */
export type PlanValidation = { ok: true; value: ValidPlan } | { ok: false; issues: PlanIssue[] };

export function validatePlan(input: unknown, rules: RuleLookup, limits: PlanLimits = DEFAULT_PLAN_LIMITS): PlanValidation {
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({ code: "SCHEMA" as const, path: issue.path.map(String).join("."), message: issue.message })),
    };
  }
  const plan = parsed.data as Plan;
  const issues: PlanIssue[] = [];
  const add = (code: PlanIssueCode, path: string, message: string) => issues.push({ code, path, message });

  if (plan.flows.length > limits.maxFlows) add("PLAN_TOO_LARGE", "flows", `${plan.flows.length} flows, more than the limit of ${limits.maxFlows}`);

  const flowIds = new Set<string>();
  plan.flows.forEach((flow, f) => {
    const flowPath = `flows.${f}`;
    if (flowIds.has(flow.id)) add("DUPLICATE_ID", `${flowPath}.id`, `flow id ${flow.id} is used twice`);
    flowIds.add(flow.id);
    if (!flow.stop) add("NO_STOP_CONDITION", `${flowPath}.stop`, "every flow must say when it is complete");
    const stepIds = new Set<string>();
    const allSteps = [
      ...flow.steps.map((step, s) => ({ step, stepPath: `${flowPath}.steps.${s}` })),
      ...(flow.onNewView ?? []).map((step, s) => ({ step, stepPath: `${flowPath}.onNewView.${s}` })),
    ];
    if (allSteps.length > limits.maxStepsPerFlow) {
      add("PLAN_TOO_LARGE", `${flowPath}.steps`, `${allSteps.length} steps, more than the limit of ${limits.maxStepsPerFlow}`);
    }
    for (const { step, stepPath } of allSteps) {
      if (stepIds.has(step.id)) add("DUPLICATE_ID", `${stepPath}.id`, `step id ${step.id} is used twice in flow ${flow.id}`);
      stepIds.add(step.id);

      const floor = actionRiskFloor(step.action);
      if (riskRank(step.risk) < riskRank(floor)) {
        add("RISK_BELOW_ACTION", `${stepPath}.risk`, `a ${step.action.type} step carries at least ${floor} risk, but is declared ${step.risk}`);
      }
      if (NEVER_RISKS.includes(step.risk)) {
        add("RISK_NEVER_ALLOWED", `${stepPath}.risk`, `${step.risk} is never allowed during the POC`);
      } else if (!DEFAULT_RISKS.includes(step.risk) && !flow.allowedSensitiveActions.includes(step.risk)) {
        add("RISK_NOT_ALLOWED", `${stepPath}.risk`, `${step.risk} is not in the flow's allowedSensitiveActions`);
      }

      const needsTarget = step.action.type === "type" || step.action.type === "pointer" || step.action.type === "keyboard"
        || (step.action.type === "probe" && activatesTarget(step.action.probe));
      if (needsTarget && !step.target) add("TARGET_REQUIRED", `${stepPath}.target`, `a ${step.action.type} step needs a target`);

      const targets: { path: string; target: TargetRef }[] = [];
      if (step.target) targets.push({ path: `${stepPath}.target`, target: step.target });
      for (const [kind, conditions] of [["pre", step.pre], ["post", step.post]] as const) {
        conditions.forEach((condition, c) => {
          if ("target" in condition) targets.push({ path: `${stepPath}.${kind}.${c}.target`, target: condition.target });
        });
      }
      step.expect.forEach((expectation, e) => {
        const path = `${stepPath}.expect.${e}`;
        if (expectation.target) targets.push({ path: `${path}.target`, target: expectation.target });
        const rule = rules.get(expectation.rule.id, expectation.rule.version);
        if (!rule) {
          add("UNKNOWN_RULE_VERSION", `${path}.rule`, `${expectation.rule.id} version ${expectation.rule.version} does not exist`);
        } else if (!rule.wcag.includes(expectation.wcag)) {
          add("WCAG_NOT_IN_RULE", `${path}.wcag`, `${expectation.rule.id} does not cover ${expectation.wcag}`);
        }
      });
      for (const { path, target } of targets) {
        for (const text of [target.name, target.text ?? ""]) {
          if (text && looksLikeSelector(text)) add("SELECTOR_IN_TARGET", path, `"${text}" looks like a selector; targets are role and accessible name only`);
        }
      }
    }
    if (flow.stop?.kind === "after-step" && !stepIds.has(flow.stop.step)) {
      add("UNKNOWN_STOP_STEP", `${flowPath}.stop.step`, `step ${flow.stop.step} is not in flow ${flow.id}`);
    }
  });

  // Dependencies: known, and acyclic.
  const byId = new Map(plan.flows.map((flow) => [flow.id, flow]));
  plan.flows.forEach((flow, f) => {
    flow.dependsOn.forEach((dependency, d) => {
      if (!byId.has(dependency)) add("UNKNOWN_DEPENDENCY", `flows.${f}.dependsOn.${d}`, `flow ${dependency} does not exist`);
    });
  });
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string, trail: string[]): boolean => {
    if (state.get(id) === "done") return false;
    if (state.get(id) === "visiting") {
      add("DEPENDENCY_CYCLE", "flows", `dependency cycle: ${[...trail, id].join(" -> ")}`);
      return true;
    }
    state.set(id, "visiting");
    for (const next of byId.get(id)?.dependsOn ?? []) if (byId.has(next) && visit(next, [...trail, id])) break;
    state.set(id, "done");
    return false;
  };
  for (const flow of plan.flows) visit(flow.id, []);

  // No literal secrets anywhere in the plan's text. Targets and values come by role, name and source.
  const texts: { path: string; text: string }[] = [];
  strings(plan, "", texts);
  for (const { path, text } of texts) {
    if (path === "target.url" || path === "createdAt" || path.endsWith(".secretRef")) continue;
    if (SECRET_PATTERN.test(text)) add("LITERAL_SECRET", path, "plans must not carry email addresses or codes; use a value source");
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: plan as ValidPlan };
}

/** Checks that an approval is well formed and binds to exactly this plan. */
export function approvalMatches(plan: Plan, input: unknown): { ok: true; approval: PlanApproval } | { ok: false; reason: string } {
  const parsed = planApprovalSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: `the approval is malformed: ${parsed.error.issues[0]?.message ?? "unknown"}` };
  if (parsed.data.planHash !== planHash(plan)) return { ok: false, reason: "the approval is for a different version of the plan" };
  return { ok: true, approval: parsed.data };
}
