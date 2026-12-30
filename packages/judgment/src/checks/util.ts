// Helpers shared by the deterministic checks. Nothing here decides a verdict.

import { TEAM_STEP, type A11yNode, type A11ySnapshot, type ControlsFacts, type EvidenceStrength, type Observation, type ReadingStream, type Rule, type ViewFacts } from "@ally-ai/shared";
import { readingStream } from "@ally-ai/capture";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";

export const INTERACTIVE_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "slider", "spinbutton",
  "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem",
]);
export const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "checkbox", "radio"]);
export const NATIVE_INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "summary", "option", "label"]);
export const LIVE_ROLES = new Set(["status", "alert", "log", "progressbar", "marquee", "timer"]);
/**
 * Scenarios whose steps are submit attempts. The team step (auditStep) counts as one: the team's
 * action is judged as a submit, so auditStep is for actions that submit or advance a form. Decision
 * 0016 lists every use and what the team step changes in each.
 */
export const SUBMIT_SCENARIOS = new Set<string>(["empty-submit", "invalid-submit", "valid-submit", "next-step", TEAM_STEP]);

export const normalize = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();

export const isVisible = (node: A11yNode) => node.bounds !== undefined && node.bounds.width > 0 && node.bounds.height > 0;

export function ancestors(snapshot: A11ySnapshot, key: string): A11yNode[] {
  const out: A11yNode[] = [];
  for (let current = snapshot.nodes[key]?.parent; current; current = snapshot.nodes[current]?.parent) out.push(snapshot.nodes[current]!);
  return out;
}

const LANDMARK_ROLES = new Set(["banner", "navigation", "main", "contentinfo", "complementary", "search"]);

/** The outermost landmark around a node, or undefined when it sits outside every landmark. */
export function landmarkOf(snapshot: A11ySnapshot, key: string): string | undefined {
  const own = snapshot.nodes[key];
  const chain = own ? [own, ...ancestors(snapshot, key)] : [];
  return chain.filter((node) => LANDMARK_ROLES.has(node.role)).at(-1)?.key;
}

export function isWithin(snapshot: A11ySnapshot, key: string, containerKey: string): boolean {
  return key === containerKey || ancestors(snapshot, key).some((node) => node.key === containerKey);
}

export function descendants(snapshot: A11ySnapshot, key: string): A11yNode[] {
  const out: A11yNode[] = [];
  const visit = (current: string) => {
    for (const child of snapshot.nodes[current]?.children ?? []) {
      out.push(snapshot.nodes[child]!);
      visit(child);
    }
  };
  visit(key);
  return out;
}

/** True for an element whose own markup makes it a control (button, input, a and the like). */
export const isNative = (node: A11yNode) => NATIVE_INTERACTIVE_TAGS.has(node.dom?.tag ?? "");

/** Each node the first time it appears in a run, in run order: a component is judged once per run. */
export function firstSightings(observations: Observation[]): { observation: Observation; snapshot: A11ySnapshot; node: A11yNode }[] {
  const seen = new Set<string>();
  const out: { observation: Observation; snapshot: A11ySnapshot; node: A11yNode }[] = [];
  for (const observation of observations) {
    const snapshot = observation.browser.after;
    for (const key of snapshot.order) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ observation, snapshot, node: snapshot.nodes[key]! });
    }
  }
  return out;
}

export function streamOf(observation: Observation): ReadingStream {
  return observation.browser.reading ?? readingStream(observation.browser.after);
}

/**
 * The element that had focus when a step's action happened: the control activated by keyboard, or
 * the field Enter was pressed in. The activation that performed the step is the last one recorded
 * (earlier ones are fallbacks that didn't work). Undefined when the pointer performed it, when the
 * team's test performed it without saying it was by keyboard (external), and for steps without an
 * activation.
 */
export function actedKey(observation: Observation): string | undefined {
  const activation = probesOf(observation, "activation").at(-1);
  if (!activation || activation.via === "pointer" || activation.via === "external") return undefined;
  return activation.via === "implicit-submit" ? activation.field : activation.key;
}

/** Observations of a submit attempt: a submit scenario with an activation recorded. */
export function submitAttempts(observations: Observation[]): Observation[] {
  return observations.filter((observation) => SUBMIT_SCENARIOS.has(observation.context.scenario) && probesOf(observation, "activation").length > 0);
}

const STYLE_CHANGE_FIELDS = ["borderColor", "borderWidth", "borderStyle", "backgroundColor"] as const;

/**
 * Fields a submit left in an error state, and how that is known:
 * - aria-invalid: the field is exposed as invalid
 * - visual: its border or background changed during the step and it is invalid by its own
 *   constraints (validity.valid false, or required and empty). Outline and box-shadow are
 *   ignored, since they double as focus indicators. Operational reading of the rule's "visually"
 *   (milestone 2 PR B plan, decision 2).
 */
export function erroredFields(observation: Observation): { key: string; via: "aria-invalid" | "visual" }[] {
  const after = observation.browser.after;
  const styles = new Map(probesOf(observation, "field-style").map((probe) => [probe.key, probe]));
  const out: { key: string; via: "aria-invalid" | "visual" }[] = [];
  for (const key of after.order) {
    const node = after.nodes[key]!;
    if (!FIELD_ROLES.has(node.role) || !isVisible(node)) continue;
    if (node.states.invalid) {
      out.push({ key, via: "aria-invalid" });
      continue;
    }
    const style = styles.get(key);
    if (!style) continue;
    const restyled = STYLE_CHANGE_FIELDS.some((name) => style.before[name] !== style.after[name]);
    const invalid = style.validAfter === false || style.requiredEmptyAfter;
    if (restyled && invalid) out.push({ key, via: "visual" });
  }
  return out;
}

/** Static text the step added, keyed by node: what "text that describes the error" can be. */
export function addedTexts(observation: Observation): A11yNode[] {
  const after = observation.browser.after;
  return (observation.browser.diff?.added ?? []).map((key) => after.nodes[key]!).filter((node) => node.role === "StaticText" && node.name.trim() !== "");
}

/**
 * The field a piece of added text is attributed to by position or wording: the nearest control
 * before it in the reading stream when that control is a field, or the field it names.
 */
export function attributedField(observation: Observation, text: A11yNode, fields: string[]): string | undefined {
  const after = observation.browser.after;
  const stream = streamOf(observation);
  const index = stream.items.findIndex((item) => item.key === text.key);
  if (index > 0) {
    for (let i = index - 1; i >= 0; i--) {
      const item = stream.items[i]!;
      if (item.kind !== "control") continue;
      if (fields.includes(item.key)) return item.key;
      break;
    }
  }
  const words = normalize(text.name);
  const named = fields.filter((key) => {
    const name = normalize(after.nodes[key]!.name);
    return name.length >= 3 && words.includes(name);
  });
  return named.length === 1 ? named[0] : undefined;
}

/** The static text a submit added that is attributed to one field (see `attributedField`). Empty when there is none. */
export function errorTextFor(observation: Observation, fieldKey: string, fields: string[]): A11yNode[] {
  return addedTexts(observation).filter((text) => attributedField(observation, text, fields) === fieldKey);
}

export interface ResultInput {
  observation: Observation;
  verdict: ResultVerdict;
  observed: string;
  criteria?: string[];
  element?: { key: string; snapshot?: A11ySnapshot };
  expected?: string;
  evidence?: CheckResult["evidence"];
  assumptions?: string[];
  confidence?: number;
  strength: EvidenceStrength;
  blocksKeyboardCompletion?: boolean;
}

/** Builds a result for `check`, defaulting `expected` to the rule's pass evidence. */
export function result(check: Check, rule: Rule, input: ResultInput): CheckResult {
  const out: CheckResult = {
    ruleId: check.ruleId,
    ruleVersion: check.ruleVersion,
    criteria: input.criteria ?? rule.wcag,
    verdict: input.verdict,
    observation: input.observation,
    expected: input.expected ?? rule.requiredEvidence.pass!.join("; "),
    observed: input.observed,
    evidence: input.evidence ?? [],
    assumptions: input.assumptions ?? [],
    confidence: input.confidence ?? 1,
    strength: input.strength,
  };
  if (input.element) out.element = { key: input.element.key, snapshot: input.element.snapshot ?? input.observation.browser.after };
  if (input.blocksKeyboardCompletion) out.blocksKeyboardCompletion = true;
  return out;
}

export const describe = (node: A11yNode) => `${node.role} "${node.name || node.text || ""}"`;

/**
 * The first observation with the view-facts group `group` for each page (its URL) of the run, in run
 * order, with that group: a check over the view facts judges each page once per run.
 */
export function factsPagesOf<G extends keyof ViewFacts>(observations: Observation[], group: G): { observation: Observation; facts: NonNullable<ViewFacts[G]> }[] {
  const seen = new Set<string>();
  const out: { observation: Observation; facts: NonNullable<ViewFacts[G]> }[] = [];
  for (const observation of observations) {
    const facts = observation.browser.facts?.[group];
    const url = observation.browser.after.url;
    if (!facts || seen.has(url)) continue;
    seen.add(url);
    out.push({ observation, facts });
  }
  return out;
}

/** The first observation with control facts for each page of the run, in run order. */
export function controlPagesOf(observations: Observation[]): { observation: Observation; controls: ControlsFacts }[] {
  return factsPagesOf(observations, "controls").map(({ observation, facts }) => ({ observation, controls: facts }));
}

/** 1st, 2nd, 3rd, 11th, 22nd: an element's place among its kind in a finding's text. */
export const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
