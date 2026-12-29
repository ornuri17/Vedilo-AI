// Loads what the criteria ledger is built from: the criteria list in a kb/criteria folder and each
// criterion's status from a rule registry. The one loader for the report CLI and the audit's
// knowledge(); each caller loads its own rules and picks its own error type. Decision 0041.

import { criterionStatuses, loadCriteria, type RuleRegistry } from "@ally-ai/kb";
import type { LedgerInput } from "./ledger.ts";

/** The criteria list's version and statuses, or a `fail` error naming every file that doesn't load. */
export function ledgerInputFrom(criteriaDir: string, registry: RuleRegistry, fail: new (message: string) => Error = Error): LedgerInput {
  const criteria = loadCriteria(criteriaDir);
  if (!criteria.ok) throw new fail(`the criteria list in ${criteriaDir} doesn't load: ${criteria.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  return { version: criteria.list.version, statuses: criterionStatuses(criteria.list, registry) };
}
