// The deterministic half of judgment (architecture brief, "Judgment"): run every check, fold
// results for the same rule and element into one finding, attach severity, validate every finding
// against the shared contract, and derive the coverage report.

import { createHash } from "node:crypto";
import {
  PHASE1_CRITERIA,
  isNoPassCriterion,
  ruleDefinesVerdict,
  validateFinding,
  type CoverageEntry,
  type Finding,
  type Phase1Criterion,
  type ProbeResult,
  type Rule,
  type RuleLookup,
  type ValidFinding,
} from "@vedilo/shared";
import type { SeverityMap } from "@vedilo/kb";
import { defaultModelPort } from "./model/default.ts";
import type { ModelPort } from "./model/types.ts";
import type { Check, CheckResult, ResultVerdict, RunContext } from "./types.ts";

const STRENGTH: Record<ResultVerdict, number> = { pass: 0, inconclusive: 1, suspected_failure: 2, confirmed_failure: 3 };

export interface Judgment {
  findings: ValidFinding[];
  coverage: CoverageEntry[];
  results: CheckResult[];
}

export interface JudgeInput {
  runId: string;
  observations: Parameters<Check["run"]>[0];
  checks: Check[];
  rules: RuleLookup;
  severity: SeverityMap;
  /** The model port of this run (a run is one `judge` call). Defaults to the port VEDILO_JUDGMENT_MODEL selects, made on first use. */
  model?: ModelPort;
  /** Rules judged later (the LLM pass), reported as not_tested. */
  notTested?: { ruleId: string; criteria: string[] }[];
  /** The phase 1 criteria, which say which criteria never read pass. PHASE1_CRITERIA unless a test passes its own. */
  criteria?: readonly Phase1Criterion[];
}

/** Throws when a check returns something its contract doesn't allow: a programming error, never a verdict. */
function assertContract(check: Check, result: CheckResult, rule: Rule): void {
  const ruleCriteria = rule.wcag;
  const where = `${check.ruleId} v${check.ruleVersion}`;
  if (result.ruleId !== check.ruleId || result.ruleVersion !== check.ruleVersion) throw new Error(`${where} returned a result for ${result.ruleId}`);
  if (!check.emits.includes(result.verdict)) throw new Error(`${where} returned ${result.verdict}, which it doesn't declare`);
  if (result.verdict !== "pass" && result.verdict !== "inconclusive" && !ruleDefinesVerdict(rule, result.verdict)) throw new Error(`${where} returned ${result.verdict}, which the rule doesn't define`);
  if (result.criteria.length === 0 || result.criteria.some((criterion) => !ruleCriteria.includes(criterion))) {
    throw new Error(`${where} returned criteria ${result.criteria.join(", ")} outside the rule`);
  }
}

const groupKey = (result: CheckResult) =>
  [result.ruleId, result.criteria.join("+"), result.element ? result.element.key : `page:${result.observation.context.scenario}`].join("|");

const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

function evidenceOf(results: CheckResult[]) {
  const seen = new Set<string>();
  const refs = results.flatMap((result) => [...result.evidence, ...result.observation.browser.evidence]);
  return refs.filter((ref) => (seen.has(`${ref.kind}:${ref.ref}`) ? false : (seen.add(`${ref.kind}:${ref.ref}`), true)));
}

function elementOf(result: CheckResult): Finding["element"] {
  if (!result.element) return undefined;
  const node = result.element.snapshot.nodes[result.element.key];
  if (!node) throw new Error(`${result.ruleId} cited ${result.element.key}, which isn't in its snapshot`);
  const element: NonNullable<Finding["element"]> = { role: node.role, name: node.name, semanticKey: node.key, treePath: node.treePath };
  if (!node.name.trim()) element.text = node.text ?? "";
  return element;
}

/** The context for one run: the given port, else the default one, made at most once. */
export function runContext(model?: ModelPort): RunContext {
  let port = model;
  return { model: () => (port ??= defaultModelPort()) };
}

/** Runs the checks over one page run and returns validated findings and coverage. */
export function judge({ runId, observations, checks, rules, severity, model, notTested = [], criteria: phase1 = PHASE1_CRITERIA }: JudgeInput): Judgment {
  const results: CheckResult[] = [];
  const context = runContext(model);
  for (const check of checks) {
    const rule = rules.get(check.ruleId, check.ruleVersion);
    if (!rule) throw new Error(`check for ${check.ruleId} v${check.ruleVersion}: the rule doesn't exist`);
    for (const verdict of check.emits) {
      if (verdict !== "pass" && verdict !== "inconclusive" && !ruleDefinesVerdict(rule, verdict) && !check.verdictsFromRule) {
        throw new Error(`check for ${check.ruleId} declares ${verdict}, which the rule doesn't define`);
      }
    }
    if (check.verdictsFromRule && !check.emits.some((verdict) => verdict !== "pass" && verdict !== "inconclusive" && ruleDefinesVerdict(rule, verdict))) {
      throw new Error(`check for ${check.ruleId} gives failures only as its rule defines them, and the rule defines none of ${check.emits.join(", ")}`);
    }
    for (const result of check.run(observations, rule, context)) {
      assertContract(check, result, rule);
      results.push(result);
    }
  }

  // Fold: one finding per rule, criteria and element (or scenario, for page-wide results). The
  // strongest verdict wins; its first occurrence supplies flow and step; evidence is pooled.
  const groups = new Map<string, CheckResult[]>();
  for (const result of results) {
    if (result.verdict === "pass") continue;
    const key = groupKey(result);
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  const findingFor = new Map<string, ValidFinding>();
  const findings: ValidFinding[] = [];
  for (const [key, group] of groups) {
    const strongest = Math.max(...group.map((result) => STRENGTH[result.verdict]));
    const lead = group.find((result) => STRENGTH[result.verdict] === strongest)!;
    const rule = rules.get(lead.ruleId, lead.ruleVersion)!;
    const candidate: Finding = {
      id: `${runId}-${shortHash(key)}`,
      runId,
      flowId: lead.observation.context.flowId,
      stepId: lead.observation.context.stepId,
      rule: { id: lead.ruleId, version: lead.ruleVersion },
      wcag: lead.criteria,
      verdict: lead.verdict as Finding["verdict"],
      evidenceStrength: lead.strength,
      ruleApplicationConfidence: lead.confidence,
      expected: lead.expected,
      observed: lead.observed,
      evidence: evidenceOf(group),
      assumptions: [...new Set(group.flatMap((result) => result.assumptions))],
      limitations: [...rule.limitations],
      severity: severity.severityFor(lead.ruleId, { blocksKeyboardCompletion: group.some((result) => result.blocksKeyboardCompletion) }),
    };
    const element = elementOf(lead);
    if (element) candidate.element = element;
    const validation = validateFinding(candidate, rules);
    if (!validation.ok) {
      throw new Error(`judgment produced an invalid finding for ${lead.ruleId}: ${validation.issues.map((issue) => `${issue.code} ${issue.message}`).join("; ")}`);
    }
    findings.push(validation.value);
    findingFor.set(key, validation.value);
  }

  // Coverage: one entry per criterion, rule, scenario and run state. A scenario that contributed to
  // a finding reports that finding's verdict; otherwise the strongest of inconclusive and pass. A
  // result with no state keeps the key and entry it had before states, so that output is unchanged.
  // A pass on a rule whose every criterion is no-pass is not a pass: it is left to a person, with
  // what the first clean result observed as the reason (decision 0054).
  const entries = new Map<string, { entry: CoverageEntry; strongest: number; noPass: boolean; passReason?: string }>();
  const isNoPassRule = (result: CheckResult) => {
    const wcag = rules.get(result.ruleId, result.ruleVersion)!.wcag;
    return wcag.length > 0 && wcag.every((criterion) => isNoPassCriterion(criterion, phase1));
  };
  for (const result of results) {
    const state = (result.state ?? result.observation.environment.state)?.id;
    for (const criterion of result.criteria) {
      const key = [criterion, result.ruleId, result.observation.context.scenario, ...(state === undefined ? [] : [state])].join("|");
      const current = entries.get(key) ?? {
        entry: { wcag: criterion, ruleId: result.ruleId, scenario: result.observation.context.scenario, outcome: "pass", findingIds: [], ...(state === undefined ? {} : { state }) },
        strongest: -1,
        noPass: isNoPassRule(result),
      };
      const finding = result.verdict === "pass" ? undefined : findingFor.get(groupKey(result));
      const verdict: ResultVerdict = finding ? finding.verdict : result.verdict;
      if (finding && (finding.verdict === "confirmed_failure" || finding.verdict === "suspected_failure") && !current.entry.findingIds.includes(finding.id)) {
        current.entry.findingIds.push(finding.id);
      }
      if (STRENGTH[verdict] > current.strongest) {
        current.strongest = STRENGTH[verdict];
        current.entry.outcome = verdict;
      }
      if (current.noPass && result.verdict === "pass" && current.passReason === undefined && result.observed.trim()) current.passReason = result.observed;
      entries.set(key, current);
    }
  }
  const coverage = [...entries.values()].map(({ entry, noPass, passReason }): CoverageEntry => {
    if (!noPass || entry.outcome !== "pass") return entry;
    return { ...entry, outcome: "not_tested", ...(passReason === undefined ? {} : { reason: passReason }), reasonCode: "needs_person" };
  });
  for (const { ruleId, criteria } of notTested) {
    for (const criterion of criteria) coverage.push({ wcag: criterion, ruleId, scenario: "all", outcome: "not_tested", findingIds: [] });
  }
  return { findings, coverage, results };
}

/** Probes of one kind from an observation. */
export function probesOf<K extends ProbeResult["kind"]>(observation: { browser: { probes: ProbeResult[] } }, kind: K): Extract<ProbeResult, { kind: K }>[] {
  return observation.browser.probes.filter((probe): probe is Extract<ProbeResult, { kind: K }> => probe.kind === kind);
}
