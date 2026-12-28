// Loads the rules, the severity map and the criteria list from kb/, found relative to this package
// (the repo's own knowledge base; audit is used from this repo in v1). Loaded once per process.

import { fileURLToPath } from "node:url";
import { criterionStatuses, loadCriteria, loadRules, loadSeverity, type RuleRegistry, type SeverityMap } from "@ally-ai/kb";
import type { LedgerInput } from "@ally-ai/reporting";

const KB_DIR = fileURLToPath(new URL("../../../kb/", import.meta.url));

export interface Knowledge {
  rules: RuleRegistry;
  severity: SeverityMap;
  /** The criteria list's version and each criterion's status from the rules: what the criteria ledger is built from. */
  criteria: LedgerInput;
}

let loaded: Knowledge | undefined;

/** The rules, severity map and criteria list, or an error naming every file that doesn't load. */
export function knowledge(): Knowledge {
  if (loaded) return loaded;
  const rules = loadRules(`${KB_DIR}rules`);
  if (rules.issues.length > 0) throw new Error(`the rules in ${KB_DIR}rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const severity = loadSeverity(`${KB_DIR}severity`, rules.registry);
  if (!severity.ok) throw new Error(`the severity map in ${KB_DIR}severity doesn't load: ${severity.issues.join("; ")}`);
  const criteria = loadCriteria(`${KB_DIR}criteria`);
  if (!criteria.ok) throw new Error(`the criteria list in ${KB_DIR}criteria doesn't load: ${criteria.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  loaded = { rules: rules.registry, severity: severity.map, criteria: { version: criteria.list.version, statuses: criterionStatuses(criteria.list, rules.registry) } };
  return loaded;
}
