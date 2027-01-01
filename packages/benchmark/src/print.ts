// Plain-text rendering of a scorecard: the per-criterion table, the suite metrics against targets,
// then the diagnostics needed to act on a failing run.

import { rate, type LedgerCounts, type Ratio, type Scorecard } from "./metrics.ts";

/** "16 settled, 0 flagged only, 8 need a person, 31 not built yet". */
export function formatLedgerCounts(counts: LedgerCounts): string {
  const person = counts["needs a person"];
  return [
    `${counts.settled} settled`,
    `${counts["flagged only"]} flagged only`,
    `${person} ${person === 1 ? "needs" : "need"} a person`,
    `${counts["not built yet"]} not built yet`,
  ].join(", ");
}

/** The ledger's counts and, against a baseline, how the settled count moved. Informational: no target. */
function ledgerLines(card: Scorecard): string[] {
  if (!card.ledger) return [];
  const total = Object.values(card.ledger).reduce((sum, count) => sum + count, 0);
  const lines = [`${formatLedgerCounts(card.ledger)} (${total} criteria)`];
  if (card.baselineLedger === "not recorded") lines.push("baseline has no ledger");
  else if (card.baselineLedger) lines.push(`settled criteria: ${card.baselineLedger.settled} to ${card.ledger.settled}`);
  return lines;
}

const percent = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const ratio = (value: Ratio | null, empty = "–") => (value === null ? "n/a" : value.den === 0 ? empty : `${value.num}/${value.den} ${percent(rate(value))}`);
const short = (verdict: string) => verdict.replace("_failure", "");

function table(header: string[], rows: string[][]): string[] {
  const widths = header.map((cell, column) => Math.max(cell.length, ...rows.map((row) => row[column]!.length)));
  const line = (cells: string[]) => cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  ").trimEnd();
  return [line(header), ...rows.map(line)];
}

function section(title: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : ["", title, ...lines.map((line) => `  ${line}`)];
}

export function formatScorecard(card: Scorecard): string {
  const runs = card.runIds.length;
  const out: string[] = [`Vedilo benchmark: ${runs} run${runs === 1 ? "" : "s"} (${card.runIds.join(", ") || "none"})`, ""];

  out.push("Per criterion");
  out.push(
    ...table(
      ["Criterion", "Cap", "Defects", "Recall", "Confirmed precision", "Suspected precision", "Inconclusive", "Stability"],
      card.criteria.map((row) => [
        `${row.criterion} ${row.title}`,
        short(row.cap),
        String(row.defects),
        ratio(row.recall),
        ratio(row.confirmedPrecision),
        ratio(row.suspectedPrecision),
        ratio(row.inconclusive),
        row.stability === null ? (runs < 2 ? "n/a (1 run)" : "n/a") : ratio(row.stability),
      ]),
    ),
  );

  out.push("", "Suite metrics against targets (proposed in docs/poc-spec.md)");
  out.push(
    ...table(
      ["Metric", "Value", "Target", "Status"],
      card.targets.map((target) => [target.label, target.display, target.target, target.status.toUpperCase()]),
    ),
  );
  out.push("Not measured on fixtures: human interventions, recall against the vendor, cost and duration (live run).");
  out.push(...section("Criteria ledger (kb/criteria, WCAG 2.2 A and AA)", ledgerLines(card)));

  const suite = card.suite;
  const floor = suite.perCriterionFloor;
  const belowFloor = suite.belowFloorWithFewDefects.map((entry) => `${entry.criterion} ${ratio(entry.recall)}`);
  out.push(
    ...section("Diagnostics", [
      `Verdict agreement: ${ratio(suite.verdictAgreement, "no detected defects")} of detected defects got exactly the expected verdict`,
      `Expected test failures observed: ${ratio(suite.expectedTestFailures, "none expected")}; unexpected test failures: ${suite.unexpectedTestFailures}`,
      `Recall below ${percent(floor.recallMin)} on criteria with fewer than ${floor.minDefects} seeded defects (not held to the floor): ` +
        (belowFloor.length > 0 ? belowFloor.join(", ") : "none"),
    ]),
  );

  const missed = card.defects.filter((defect) => defect.detectedRuns < defect.runs);
  out.push(
    ...section(
      `Missed defects (${missed.length})`,
      missed.map(
        (defect) => `${defect.id}  ${defect.wcag} ${short(defect.expectedVerdict)}, ${defect.severity}: detected in ${defect.detectedRuns} of ${defect.runs} runs`,
      ),
    ),
  );
  out.push(
    ...section(
      `False positives (${card.falsePositives.length})`,
      card.falsePositives.map(
        (fp) =>
          `${fp.run} ${fp.fixture} ${fp.wcag} ${short(fp.verdict)}  ${fp.target}  finding ${fp.findingId} (${fp.ruleId})` +
          (fp.contradicts ? `  contradicts expected pass ${fp.contradicts}` : ""),
      ),
    ),
  );
  out.push(
    ...section(
      `Duplicate findings, counted against precision (${card.duplicates.length})`,
      card.duplicates.map(
        (duplicate) =>
          `${duplicate.run} ${duplicate.fixture} ${duplicate.wcag} ${short(duplicate.verdict)}  finding ${duplicate.findingId} repeats ${duplicate.duplicateOf} (${duplicate.defectId})`,
      ),
    ),
  );
  out.push(
    ...section(
      `Additional instances of page-level defects, excluded from precision (${card.additionalInstances.length})`,
      card.additionalInstances.map(
        (instance) =>
          `${instance.run} ${instance.fixture} ${instance.wcag} ${short(instance.verdict)}  ${instance.target}  finding ${instance.findingId}, ` +
          `after ${instance.instanceOf} (${instance.defectId})`,
      ),
    ),
  );
  out.push(
    ...section(
      "Verdict disagreements",
      card.defects
        .filter((defect) => defect.detectedRuns > 0 && (defect.verdicts.length !== 1 || defect.verdicts[0] !== defect.expectedVerdict))
        .map((defect) => `${defect.id}  expected ${short(defect.expectedVerdict)}, got ${defect.verdicts.map(short).join(" and ")}`),
    ),
  );
  out.push(
    ...section(
      "Partly found defects (some listed elements were not named by any finding)",
      card.defects
        .filter((defect) => defect.detectedRuns > 0 && defect.elementsListed > 0 && defect.elementsFound < defect.elementsListed)
        .map((defect) => `${defect.id}  ${defect.elementsFound} of ${defect.elementsListed} elements`),
    ),
  );
  out.push(
    ...section(
      "Matched under a different rule id (scored anyway)",
      card.ruleDifferences.map((entry) => `${entry.run} ${entry.defectId}  finding ${entry.findingId} cites ${entry.ruleId}`),
    ),
  );
  out.push(
    ...section(
      "Test failures",
      card.testFailures.map((entry) =>
        entry.problem === "missing" ? `${entry.run} ${entry.fixture}: expected ${entry.reason}, not reported` : `${entry.run} ${entry.fixture}: unexpected ${entry.reason}`,
      ),
    ),
  );
  if (suite.regressions !== null) {
    out.push(
      ...section(
        `Regressions against the baseline (${card.regressions.length})`,
        card.regressions.map((entry) => (entry.kind === "missed_defect" ? `defect ${entry.ref} is no longer detected` : `new false positive ${entry.ref}`)),
      ),
    );
  }
  out.push(
    ...section(
      `Model-judged rules off their seeded defects, fails the score (${card.modelRuleProblems.length})`,
      card.modelRuleProblems.map((entry) =>
        entry.problem === "seeded_defect_missed"
          ? `${entry.run} ${entry.fixture}: ${entry.ruleId} missed its seeded defect ${entry.ref}`
          : `${entry.run} ${entry.fixture}: ${entry.ruleId} finding ${entry.ref} on a fixture that seeds no ${entry.ruleId} defect`,
      ),
    ),
  );
  out.push(...section(`Warnings (${card.warnings.length})`, card.warnings));
  out.push(...section(`Invalid input, left out of the scores (${card.invalid.length})`, card.invalid));
  return `${out.join("\n")}\n`;
}
