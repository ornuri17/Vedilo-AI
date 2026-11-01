// Loads and validates every rule file under kb/rules. A rule lives at <area>/<name>/v<N>.yaml and
// holds rule.<area>.<name> version N. Every version is kept, because findings cite { id, version }.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { parse } from "yaml";
import { CAP_LIFTING_STRENGTH, getPhase1Criterion, meetsStrength, type Rule, type RuleLookup } from "@ally-ai/shared";
import { RULE_ID_PATTERN, ruleSchema } from "./schema.ts";

export interface RuleRegistry extends RuleLookup {
  all(): Rule[];
  latest(id: string): Rule | undefined;
  ids(): string[];
}

export interface RuleLoadIssue {
  /** Path relative to the rules directory. */
  file: string;
  message: string;
}

export interface RuleLoadResult {
  ok: boolean;
  /** The rules that loaded cleanly; when ok is false, the problem files are left out. */
  registry: RuleRegistry;
  issues: RuleLoadIssue[];
}

const RULE_PATH_PATTERN = /^([^/]+)\/([^/]+)\/v([1-9]\d*)\.yaml$/;

export function createRegistry(rules: Rule[]): RuleRegistry {
  const byKey = new Map(rules.map((rule) => [`${rule.id}@${rule.version}`, rule]));
  const sorted = [...rules].sort((a, b) => a.id.localeCompare(b.id) || a.version - b.version);
  return {
    get: (id, version) => byKey.get(`${id}@${version}`),
    has: (id) => sorted.some((rule) => rule.id === id),
    all: () => [...sorted],
    latest: (id) => sorted.filter((rule) => rule.id === id).at(-1),
    ids: () => [...new Set(sorted.map((rule) => rule.id))],
  };
}

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

/** Problems with a rule that the schema alone can't express. */
function ruleIssues(rule: Rule, file: string): string[] {
  const problems: string[] = [];
  const pathMatch = RULE_PATH_PATTERN.exec(file);
  const idMatch = RULE_ID_PATTERN.exec(rule.id);
  if (pathMatch && idMatch) {
    const [, area, name, version] = pathMatch;
    if (idMatch[1] !== area || idMatch[2] !== name) {
      problems.push(`id ${rule.id} does not match its path; expected rule.${area}.${name}`);
    }
    if (Number(version) !== rule.version) {
      problems.push(`version ${rule.version} does not match its file name v${version}.yaml`);
    }
  }
  if (rule.requiredEvidence.confirmed_failure && !meetsStrength(rule.minEvidenceStrength, CAP_LIFTING_STRENGTH)) {
    const capped = rule.wcag.filter((criterion) => getPhase1Criterion(criterion)?.cap === "suspected_failure");
    if (capped.length > 0) {
      problems.push(
        `defines confirmed_failure evidence, but ${capped.join(", ")} is capped at suspected_failure in phase 1; ` +
          `remove it or raise minEvidenceStrength to ${CAP_LIFTING_STRENGTH}`,
      );
    }
  }
  if (new Set(rule.wcag).size !== rule.wcag.length) problems.push("wcag lists a criterion twice");
  if (new Set(rule.fixtures).size !== rule.fixtures.length) problems.push("fixtures lists a fixture twice");
  return problems;
}

/** Loads every rule under `dir`, reporting all problems in one pass. */
export function loadRules(dir: string): RuleLoadResult {
  const issues: RuleLoadIssue[] = [];
  const rules: Rule[] = [];
  const seen = new Map<string, string>();

  for (const file of listFiles(dir)) {
    if (file === "README.md") continue;
    if (!RULE_PATH_PATTERN.test(file)) {
      issues.push({ file, message: "unexpected file; rules live at <area>/<name>/v<N>.yaml" });
      continue;
    }
    let data: unknown;
    try {
      data = parse(readFileSync(join(dir, file), "utf8"));
    } catch (error) {
      issues.push({ file, message: `invalid YAML: ${(error as Error).message}` });
      continue;
    }
    const parsed = ruleSchema.safeParse(data);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const path = issue.path.map(String).join(".");
        issues.push({ file, message: path ? `${path}: ${issue.message}` : issue.message });
      }
      continue;
    }
    const rule: Rule = parsed.data;
    const problems = ruleIssues(rule, file);
    const key = `${rule.id}@${rule.version}`;
    const earlier = seen.get(key);
    if (earlier) problems.push(`${rule.id} v${rule.version} is already defined in ${earlier}`);
    if (problems.length > 0) {
      issues.push(...problems.map((message) => ({ file, message })));
      continue;
    }
    seen.set(key, file);
    rules.push(rule);
  }

  return { ok: issues.length === 0, registry: createRegistry(rules), issues };
}
