// The criteria ledger: every criterion of the criteria list (kb/criteria) with its status after a
// run. Pure: it combines each criterion's static status (criterionStatuses in @ally-ai/kb) with the
// run's coverage entries and adds no verdict of its own. No status reads as a pass: a clean
// settled criterion says what was tested and that a person checks the rest. Decision 0041.

import type { CoverageEntry, CriterionStatusRow } from "@ally-ai/shared";
import { LEDGER_STATUSES, type Ledger, type LedgerCounts, type LedgerRow, type LedgerStatus } from "./schema.ts";

/** What the ledger is built from: the list's version and the statuses from criterionStatuses(list, registry). */
export interface LedgerInput {
  version: number;
  statuses: readonly CriterionStatusRow[];
}

/** The reason on a settled criterion that this run tested and found nothing for. Never "pass". */
export const CLEAN_RESULT = "Nothing found in what was tested; a person checks the rest.";
export const NOT_BUILT = "No rule tests this criterion yet; a person checks it.";
export const LEFT_TO_A_PERSON = "The run left this check to a person.";
export const NO_COVERAGE = "Not tested in this run: no rule for it ran.";
export const NO_REASON_GIVEN = "Not tested in this run; the run gave no reason.";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const sentence = (value: string) => (/[.!?]$/.test(value) ? value : `${value}.`);
const distinct = (values: (string | undefined)[]) => [...new Set(values.filter((value): value is string => value !== undefined && value.trim() !== ""))];

/** What the run's tested entries for a settled criterion found, in one line. */
function outcomeReason(entries: readonly CoverageEntry[]): string {
  const failures = entries.filter((entry) => entry.outcome === "confirmed_failure" || entry.outcome === "suspected_failure").length;
  const inconclusive = entries.filter((entry) => entry.outcome === "inconclusive").length;
  if (failures > 0) return `${plural(failures, "check", "checks")} found a failure in this run; see the findings. A person checks the rest.`;
  if (inconclusive > 0) return `Nothing found in what was tested, but ${plural(inconclusive, "check was", "checks were")} inconclusive; a person checks the rest.`;
  return CLEAN_RESULT;
}

function rowFor(entry: CriterionStatusRow, coverage: readonly CoverageEntry[]): LedgerRow {
  const { criterion } = entry;
  const base = { id: criterion.id, title: criterion.title, level: criterion.level };
  const lookAt = criterion.allyCan === "flag" ? { lookAt: criterion.lookAt } : {};
  const personReason = criterion.allyCan === "flag" ? criterion.personReason : undefined;

  // No rule: nothing the run did can change the status.
  if (entry.status === "not built yet") return { ...base, status: entry.status, reason: NOT_BUILT };
  if (entry.status === "needs a person") return { ...base, status: entry.status, reason: personReason ?? LEFT_TO_A_PERSON, ...lookAt };

  const entries = coverage.filter((item) => item.wcag === criterion.id);
  const tested = entries.filter((item) => item.outcome !== "not_tested");
  if (tested.length === 0) {
    const toPerson = entries.filter((item) => item.reasonCode === "needs_person");
    if (toPerson.length > 0) {
      const reasons = distinct(toPerson.map((item) => item.reason));
      return { ...base, status: "needs a person", reason: personReason ?? (reasons.length > 0 ? sentence(reasons.join("; ")) : LEFT_TO_A_PERSON), ...lookAt };
    }
    const reasons = distinct(entries.map((item) => item.reason));
    const reason = entries.length === 0 ? NO_COVERAGE : reasons.length === 0 ? NO_REASON_GIVEN : sentence(`Not tested in this run: ${reasons.join("; ")}`);
    return { ...base, status: "not tested in this run", reason, ...lookAt };
  }

  if (entry.status === "flagged only") return { ...base, status: entry.status, reason: personReason ?? outcomeReason(tested), ...lookAt };
  return { ...base, status: entry.status, reason: outcomeReason(tested), ...(entry.strongestVerdict === "suspected_failure" ? { strongestVerdict: entry.strongestVerdict } : {}) };
}

export function countLedger(rows: readonly LedgerRow[]): LedgerCounts {
  const counts = Object.fromEntries(LEDGER_STATUSES.map((status) => [status, 0])) as Record<LedgerStatus, number>;
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/** Every criterion of the list, in its order, with its status after a run with these coverage entries. */
export function buildLedger(input: LedgerInput, coverage: readonly CoverageEntry[]): Ledger {
  const rows = input.statuses.map((entry) => rowFor(entry, coverage));
  return { criteriaVersion: input.version, total: rows.length, counts: countLedger(rows), rows };
}

/** The summary line under the ledger's heading: "16 of 55 settled by Ally, 0 flagged only, 8 need a person, 31 not built yet." */
export function ledgerSummary(ledger: Pick<Ledger, "total" | "counts">): string {
  const c = ledger.counts;
  const parts = [
    `${c.settled} of ${ledger.total} settled by Ally`,
    `${c["flagged only"]} flagged only`,
    `${c["needs a person"]} ${c["needs a person"] === 1 ? "needs" : "need"} a person`,
    `${c["not built yet"]} not built yet`,
    ...(c["not tested in this run"] > 0 ? [`${c["not tested in this run"]} not tested in this run`] : []),
  ];
  return `${parts.join(", ")}.`;
}

/** The clause the "This is not a pass" message gains: "of the 55 criteria, 16 are settled by Ally, … and 31 are not built yet". */
export function ledgerClause(ledger: Pick<Ledger, "total" | "counts">): string {
  const c = ledger.counts;
  const be = (n: number) => `${n} ${n === 1 ? "is" : "are"}`;
  const parts = [
    `${be(c.settled)} settled by Ally`,
    ...(c["flagged only"] > 0 ? [`${be(c["flagged only"])} flagged only`] : []),
    `${c["needs a person"]} ${c["needs a person"] === 1 ? "needs" : "need"} a person`,
    `${be(c["not built yet"])} not built yet`,
    ...(c["not tested in this run"] > 0 ? [`${c["not tested in this run"]} ${c["not tested in this run"] === 1 ? "was" : "were"} not tested in this run`] : []),
  ];
  const last = parts.pop();
  return `of the ${ledger.total} criteria, ${parts.join(", ")} and ${last}`;
}
