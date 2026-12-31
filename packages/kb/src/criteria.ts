// Loads and checks the criteria list (format ally-ai.criteria/v1), and works out each criterion's
// status from the list and the loaded rules. The list never decides what counts as a failure: a
// criterion is settled only when a rule in kb/rules names it. Decision 0037.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import {
  CRITERIA_FORMAT,
  CRITERION_LEVELS,
  CRITERION_STATUSES,
  PHASE1_CRITERIA,
  isNoPassCriterion,
  type CriteriaList,
  type Criterion,
  type CriterionStatus,
  type CriterionStatusRow,
  type Phase1Criterion,
} from "@vedilo/shared";
import type { RuleRegistry } from "./load.ts";
import { RULE_ID_PATTERN } from "./schema.ts";

/** The one list file in a criteria directory, such as kb/criteria. */
export const CRITERIA_FILE = "wcag-2.2-a-aa.yaml";

/** A WCAG success criterion number: principle 1 to 4, then guideline and criterion. */
export const CRITERION_ID_PATTERN = /^[1-4]\.[1-9]\d*\.[1-9]\d*$/;

const oneLine = z
  .string()
  .refine((value) => value.trim().length > 0, "must not be empty")
  .refine((value) => !/[\r\n]/.test(value), "must be one line");

const criterionBase = {
  id: z.string(),
  title: oneLine,
  level: z.enum(CRITERION_LEVELS),
  url: z.url({ protocol: /^https$/, hostname: /^www\.w3\.org$/, error: "must be the W3C Understanding page (https://www.w3.org/...)" }),
  rules: z.array(z.string().regex(RULE_ID_PATTERN, "must look like rule.<area>.<name>")),
};

// Strict on both sides: a settle criterion can't carry a person's reason, and a flag criterion must.
const criterionSchema = z.discriminatedUnion("vediloCan", [
  z.strictObject({ ...criterionBase, vediloCan: z.literal("settle") }),
  z.strictObject({ ...criterionBase, vediloCan: z.literal("flag"), personReason: oneLine, lookAt: oneLine }),
]);

export const criteriaListSchema = z.strictObject({
  format: z.literal(CRITERIA_FORMAT),
  version: z.number().int().positive(),
  criteria: z.array(criterionSchema).min(1),
});

// The schema must describe exactly the shared type; this fails to compile if they drift apart.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const schemaMatchesType: Equals<z.infer<typeof criteriaListSchema>, CriteriaList> = true;
void schemaMatchesType;

export interface CriteriaLoadIssue {
  /** Path relative to the criteria directory. */
  file: string;
  message: string;
}

export type CriteriaLoadResult =
  | { ok: true; list: CriteriaList; issues: [] }
  | { ok: false; list?: undefined; issues: CriteriaLoadIssue[] };

/** Loads the list file in `dir`, reporting every schema problem in one pass. */
export function loadCriteria(dir: string): CriteriaLoadResult {
  const issues: CriteriaLoadIssue[] = [];
  const files = readdirSync(dir, { withFileTypes: true });
  for (const entry of files) {
    if (entry.name === CRITERIA_FILE || entry.name === "README.md") continue;
    issues.push({ file: entry.name, message: `unexpected file; the list lives in ${CRITERIA_FILE}` });
  }
  if (!files.some((entry) => entry.isFile() && entry.name === CRITERIA_FILE)) {
    return { ok: false, issues: [...issues, { file: CRITERIA_FILE, message: "missing" }] };
  }
  let data: unknown;
  try {
    data = parse(readFileSync(join(dir, CRITERIA_FILE), "utf8"));
  } catch (error) {
    return { ok: false, issues: [...issues, { file: CRITERIA_FILE, message: `invalid YAML: ${(error as Error).message}` }] };
  }
  const parsed = criteriaListSchema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.map(String).join(".");
      issues.push({ file: CRITERIA_FILE, message: path ? `${path}: ${issue.message}` : issue.message });
    }
  }
  if (!parsed.success || issues.length > 0) return { ok: false, issues };
  return { ok: true, list: parsed.data, issues: [] };
}

/** The ids of the loaded rules whose latest version names `criterionId`. */
function rulesNaming(registry: RuleRegistry, criterionId: string): string[] {
  return registry.ids().filter((id) => registry.latest(id)?.wcag.includes(criterionId));
}

/**
 * Problems that keep the list, the rules and PHASE1_CRITERIA in step. Empty means they agree.
 * `phase1` is PHASE1_CRITERIA unless a test passes its own.
 */
export function checkCriteria(list: CriteriaList, registry: RuleRegistry, phase1: readonly Phase1Criterion[] = PHASE1_CRITERIA): string[] {
  const problems: string[] = [];
  const byId = new Map<string, Criterion>();

  for (const criterion of list.criteria) {
    const { id } = criterion;
    if (!CRITERION_ID_PATTERN.test(id)) problems.push(`${id}: not a WCAG criterion number such as 1.3.1`);
    if (byId.has(id)) problems.push(`${id}: listed twice`);
    else byId.set(id, criterion);
    const seenRules = new Set<string>();
    for (const ruleId of criterion.rules) {
      if (seenRules.has(ruleId)) problems.push(`${id}: lists ${ruleId} twice`);
      seenRules.add(ruleId);
      const rule = registry.latest(ruleId);
      if (!rule) problems.push(`${id}: lists ${ruleId}, but no loaded rule has that id`);
      else if (!rule.wcag.includes(id)) problems.push(`${id}: lists ${ruleId}, but that rule's wcag doesn't name ${id}`);
    }
  }

  for (const ruleId of registry.ids()) {
    for (const criterionId of registry.latest(ruleId)?.wcag ?? []) {
      const criterion = byId.get(criterionId);
      if (!criterion) problems.push(`${ruleId}: its wcag names ${criterionId}, which the list doesn't have`);
      else if (!criterion.rules.includes(ruleId)) problems.push(`${criterionId}: doesn't list ${ruleId}, whose wcag names it`);
    }
  }

  for (const entry of phase1) {
    const criterion = byId.get(entry.id);
    if (!criterion) {
      problems.push(`${entry.id}: in PHASE1_CRITERIA but not in the list`);
      continue;
    }
    if (criterion.title !== entry.title) {
      problems.push(`${entry.id}: the list's title "${criterion.title}" differs from PHASE1_CRITERIA's "${entry.title}"`);
    }
    if (criterion.level !== entry.level) {
      problems.push(`${entry.id}: the list's level ${criterion.level} differs from PHASE1_CRITERIA's ${entry.level}`);
    }
    // A flag criterion never reads pass, and only noPass makes judgment hold to that (decision 0054).
    if (criterion.vediloCan === "flag" && entry.noPass !== true) problems.push(`${entry.id}: vediloCan is flag in the list, but PHASE1_CRITERIA doesn't set noPass`);
    if (criterion.vediloCan === "settle" && entry.noPass === true) problems.push(`${entry.id}: PHASE1_CRITERIA sets noPass, but vediloCan is settle in the list`);
  }

  // Judgment turns a pass into not_tested only when every criterion of the rule is no-pass, so a
  // rule that mixes the two would let its no-pass criterion read pass.
  for (const ruleId of registry.ids()) {
    const wcag = registry.latest(ruleId)?.wcag ?? [];
    const noPass = wcag.filter((criterionId) => isNoPassCriterion(criterionId, phase1));
    if (noPass.length > 0 && noPass.length < wcag.length) {
      problems.push(`${ruleId}: names no-pass ${noPass.join(", ")} with ${wcag.filter((id) => !noPass.includes(id)).join(", ")}, so a clean check would read pass on ${noPass.join(", ")}`);
    }
  }

  return problems;
}

function statusOf(criterion: Criterion, hasRule: boolean): CriterionStatus {
  if (hasRule) return criterion.vediloCan === "settle" ? "settled" : "flagged only";
  return criterion.vediloCan === "flag" ? "needs a person" : "not built yet";
}

/**
 * Each criterion's status from the list and the loaded rules, in the list's order. Only a rule
 * makes a criterion settled; a criterion capped at suspected still counts as settled, and its row
 * says so in strongestVerdict.
 */
export function criterionStatuses(
  list: CriteriaList,
  registry: RuleRegistry,
  phase1: readonly Phase1Criterion[] = PHASE1_CRITERIA,
): CriterionStatusRow[] {
  const caps = new Map(phase1.map((entry) => [entry.id, entry.cap]));
  return list.criteria.map((criterion) => {
    const ruleIds = rulesNaming(registry, criterion.id);
    const row: CriterionStatusRow = { criterion, status: statusOf(criterion, ruleIds.length > 0), ruleIds };
    const cap = caps.get(criterion.id);
    if (ruleIds.length > 0 && cap === "suspected_failure") row.strongestVerdict = cap;
    return row;
  });
}

/** How many criteria have each status; every status is present, with 0 when none has it. */
export function countStatuses(rows: readonly CriterionStatusRow[]): Record<CriterionStatus, number> {
  const counts = Object.fromEntries(CRITERION_STATUSES.map((status) => [status, 0])) as Record<CriterionStatus, number>;
  for (const row of rows) counts[row.status] += 1;
  return counts;
}
