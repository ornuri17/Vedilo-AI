// The criteria ledger: every criterion of the criteria list (kb/criteria) with its status after a
// run. Pure: it combines each criterion's static status (criterionStatuses in @vedilo/kb) with the
// run's coverage entries and adds no verdict of its own. No status reads as a pass: a clean
// settled criterion says what was tested and that a person checks the rest. Decision 0041. Each
// tested criterion also says which run states it was tested in (decision 0057).

import { DESKTOP_STATE_IDS, RUN_STATES, runState, type CoverageEntry, type CriterionStatusRow, type RunState, type TestFailureReason } from "@vedilo/shared";
import { LEDGER_STATUSES, type Ledger, type LedgerCounts, type LedgerRow, type LedgerStatus, type TestedIn } from "./schema.ts";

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

/** What stopped a run's flows: how many flows it had, and the flow and reason of each test failure. */
export interface RunStops {
  flowsTotal: number;
  /** One per test failure. `flow` tells flows apart, so a flow with two failures of one reason counts once. */
  failures: readonly { flow: string; reason: TestFailureReason }[];
}

/** What stopped a flow, in the words that follow "stopped by". */
export const STOPPED_BY: Record<TestFailureReason, string> = {
  captcha: "a CAPTCHA",
  sso: "a single sign-on wall",
  ambiguous_target: "a target that matched more than one element",
  target_not_found: "a target that wasn't found",
  budget_exceeded: "the run's budget",
  blocked_risk_class: "a step the risk policy blocks",
  site_changed: "a change to the page since it was approved",
  environment_error: "an error in the test environment",
};

/**
 * The reason on a criterion with no coverage entry in a run whose flows were stopped:
 * "Not tested in this run: 26 of 28 flows were stopped by a CAPTCHA before a rule for it could run."
 * Undefined when the run recorded no test failure, so the row keeps NO_COVERAGE. A parked flow
 * records no reason of its own, so only test failures are named.
 */
export function stoppedReason(stops: RunStops | undefined): string | undefined {
  if (!stops || stops.failures.length === 0) return undefined;
  const flowsByReason = new Map<TestFailureReason, Set<string>>();
  for (const { flow, reason } of stops.failures) flowsByReason.set(reason, (flowsByReason.get(reason) ?? new Set<string>()).add(flow));
  const stopped = new Set(stops.failures.map((failure) => failure.flow)).size;
  const total = Math.max(stops.flowsTotal, stopped);
  const flows = stopped < total ? `${stopped} of ${plural(total, "flow", "flows")} ${stopped === 1 ? "was" : "were"}` : total === 1 ? "the flow was" : `all ${total} flows were`;
  const byReason = [...flowsByReason].map(([reason, ids]) => ({ by: STOPPED_BY[reason], count: ids.size })).sort((a, b) => b.count - a.count || a.by.localeCompare(b.by));
  if (byReason.length === 1) return `Not tested in this run: ${flows} stopped by ${byReason[0]!.by} before a rule for it could run.`;
  return `Not tested in this run: ${flows} stopped before a rule for it could run, ${listOf(byReason.map(({ by, count }) => `${count} by ${by}`))}.`;
}

/** What an entry without a `state` was tested in: the run's environment (its state, else its window size). */
export interface LedgerEnvironment {
  viewport: { width: number; height: number };
  state?: RunState;
}

export const DESKTOP_ONLY = "tested on desktop only";
/** The label of an entry with no state in a run whose environment wasn't recorded. */
export const SIZE_NOT_RECORDED = "a window size not recorded";
/** A window at least as wide as desktop-1280, and not taller than wide, is a desktop size. */
const DESKTOP_MIN_WIDTH = RUN_STATES["desktop-1280"].viewport.width;

const isDesktopWindow = (viewport: { width: number; height: number }) => viewport.width >= DESKTOP_MIN_WIDTH && viewport.width >= viewport.height;
/** A state at a desktop size with no zoom and the page's own text spacing. */
const isDesktopState = (state: RunState) => isDesktopWindow(state.viewport) && (state.zoom === undefined || state.zoom === 1) && state.textSpacing === undefined;

/** What one tested entry was tested in: its state's id, else the environment's state, else its window size. */
function stateOf(entry: CoverageEntry, environment: LedgerEnvironment | undefined): { label: string; desktop: boolean } {
  const id = entry.state ?? environment?.state?.id;
  if (id !== undefined) {
    if ((DESKTOP_STATE_IDS as readonly string[]).includes(id)) return { label: id, desktop: true };
    if (runState(id) !== undefined) return { label: id, desktop: false };
    // A state the code doesn't name is a desktop size only when the run recorded it as one.
    const recorded = environment?.state?.id === id ? environment.state : undefined;
    return { label: id, desktop: recorded !== undefined && isDesktopState(recorded) };
  }
  if (!environment) return { label: SIZE_NOT_RECORDED, desktop: false };
  const { width, height } = environment.viewport;
  const named = DESKTOP_STATE_IDS.find((stateId) => RUN_STATES[stateId].viewport.width === width && RUN_STATES[stateId].viewport.height === height);
  return { label: named ?? `${width} by ${height} pixels`, desktop: isDesktopWindow(environment.viewport) };
}

/** "a", "a and b", "a, b and c". */
export function listOf(items: readonly string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The run states a criterion's tested entries were tested in, in the order the run first used them:
 * "tested on desktop only" when every one was a desktop size, otherwise the states by name.
 * Undefined when no entry was tested.
 */
export function testedIn(entries: readonly CoverageEntry[], environment?: LedgerEnvironment): TestedIn | undefined {
  const labels = new Map<string, boolean>();
  for (const entry of entries) {
    if (entry.outcome === "not_tested") continue;
    const { label, desktop } = stateOf(entry, environment);
    if (!labels.has(label)) labels.set(label, desktop);
  }
  if (labels.size === 0) return undefined;
  const states = [...labels.keys()];
  return { states, text: [...labels.values()].every(Boolean) ? DESKTOP_ONLY : `tested in ${listOf(states)}` };
}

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

function rowFor(entry: CriterionStatusRow, coverage: readonly CoverageEntry[], environment: LedgerEnvironment | undefined, stopped: string | undefined): LedgerRow {
  const { criterion } = entry;
  const base = { id: criterion.id, title: criterion.title, level: criterion.level };
  const lookAt = criterion.vediloCan === "flag" ? { lookAt: criterion.lookAt } : {};
  const personReason = criterion.vediloCan === "flag" ? criterion.personReason : undefined;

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
    const reason = entries.length === 0 ? (stopped ?? NO_COVERAGE) : reasons.length === 0 ? NO_REASON_GIVEN : sentence(`Not tested in this run: ${reasons.join("; ")}`);
    return { ...base, status: "not tested in this run", reason, ...lookAt };
  }

  const where = { testedIn: testedIn(tested, environment)! }; // defined: tested is not empty
  if (entry.status === "flagged only") return { ...base, status: entry.status, reason: personReason ?? outcomeReason(tested), ...lookAt, ...where };
  return { ...base, status: entry.status, reason: outcomeReason(tested), ...where, ...(entry.strongestVerdict === "suspected_failure" ? { strongestVerdict: entry.strongestVerdict } : {}) };
}

export function countLedger(rows: readonly LedgerRow[]): LedgerCounts {
  const counts = Object.fromEntries(LEDGER_STATUSES.map((status) => [status, 0])) as Record<LedgerStatus, number>;
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

/**
 * Every criterion of the list, in its order, with its status after a run with these coverage entries
 * and, on a tested one, where it was tested. `environment` stands in for the state of an entry that
 * has none; without it, such an entry reads "a window size not recorded". With `stops`, a criterion
 * with no coverage entry says what stopped the run (stoppedReason), not "no rule for it ran".
 */
export function buildLedger(input: LedgerInput, coverage: readonly CoverageEntry[], environment?: LedgerEnvironment, stops?: RunStops): Ledger {
  const stopped = stoppedReason(stops);
  const rows = input.statuses.map((entry) => rowFor(entry, coverage, environment, stopped));
  return { criteriaVersion: input.version, total: rows.length, counts: countLedger(rows), rows };
}

/** How many criteria the run tested: the rows with a "Tested in" value, settled or flagged only. */
export function ledgerTested(ledger: Pick<Ledger, "rows">): number {
  return ledger.rows.filter((row) => row.testedIn !== undefined).length;
}

/** The summary line under the ledger's heading: "16 of 55 settled by Vedilo, 0 flagged only, 8 need a person, 31 not built yet." */
export function ledgerSummary(ledger: Pick<Ledger, "total" | "counts">): string {
  const c = ledger.counts;
  const parts = [
    `${c.settled} of ${ledger.total} settled by Vedilo`,
    `${c["flagged only"]} flagged only`,
    `${c["needs a person"]} ${c["needs a person"] === 1 ? "needs" : "need"} a person`,
    `${c["not built yet"]} not built yet`,
    ...(c["not tested in this run"] > 0 ? [`${c["not tested in this run"]} not tested in this run`] : []),
  ];
  return `${parts.join(", ")}.`;
}

/** The clause the "This is not a pass" message gains: "of the 55 criteria, 16 are settled by Vedilo, … and 31 are not built yet". */
export function ledgerClause(ledger: Pick<Ledger, "total" | "counts">): string {
  const c = ledger.counts;
  const be = (n: number) => `${n} ${n === 1 ? "is" : "are"}`;
  const parts = [
    `${be(c.settled)} settled by Vedilo`,
    ...(c["flagged only"] > 0 ? [`${be(c["flagged only"])} flagged only`] : []),
    `${c["needs a person"]} ${c["needs a person"] === 1 ? "needs" : "need"} a person`,
    `${be(c["not built yet"])} not built yet`,
    ...(c["not tested in this run"] > 0 ? [`${c["not tested in this run"]} ${c["not tested in this run"] === 1 ? "was" : "were"} not tested in this run`] : []),
  ];
  const last = parts.pop();
  return `of the ${ledger.total} criteria, ${parts.join(", ")} and ${last}`;
}
