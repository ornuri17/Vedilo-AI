// The Markdown `ally-ai watch` prints for a history of runs (watchRuns in packages/reporting). A
// quiet night, with nothing new or fixed since the last run that held a report, is exactly one
// line. Otherwise: a heading and a count line, then New, Fixed, Not checked, Flaky and the runs
// that were gaps, then the per-criterion trend of confirmed findings and the standing line. With no
// baseline the text says so and is never the quiet line. Decision 0055.
//
// Every value that came from a report or from the disk (rule ids, names, tree paths, folders, call
// ids, run names, reasons) goes in through inert() from pr-text.ts, so page text never reaches the
// text as Markdown or HTML and mentions nobody. The whole text gets the folder's scrub once more at
// the end.

import { STANDING_LINE, type WatchedFinding, type WatchResult, type WatchState } from "@ally-ai/reporting";
import { NO_BASELINE } from "./cli.ts";
import { findingLine, inert } from "./pr-text.ts";
import { scrubDocument } from "./scrub.ts";

/** A trend cell for a run that was a gap or didn't test the criterion: never 0. */
export const GAP_CELL = "–";

/** The one line of a quiet night. `since` is the last run before the latest that held a report. */
export function quietLine(result: WatchResult): string {
  return `Nothing new or fixed since ${inert(sinceRun(result))}: ${result.stillOpen.length} still open, ${result.flaky.length} flaky, ${result.notChecked.length} not checked.`;
}

/** The last run before the latest that held a report: the one tonight is measured against. */
function sinceRun(result: WatchResult): string {
  const gaps = new Set(result.gaps.map(({ run }) => run));
  return result.runs.slice(0, -1).filter((run) => !gaps.has(run)).at(-1) ?? result.latest;
}

const isQuiet = (result: WatchResult) => result.baseline && result.new.length === 0 && result.fixed.length === 0;

/** How often the runs that checked a flaky finding found it. */
function sightings(states: readonly WatchState[]): string {
  const checked = states.filter(({ state }) => state !== "unknown");
  const found = checked.filter(({ state }) => state === "present").length;
  return `found in ${found} of the ${checked.length} runs that checked it`;
}

/** A table cell: inert, with `|` escaped so a value can't add a column. */
const cell = (value: string) => inert(value).replace(/\|/g, "\\|");

function trendTable(result: WatchResult): string[] {
  if (result.trend.length === 0) return ["No criterion was named in these runs."];
  return [
    `| Criterion | ${result.runs.map(cell).join(" | ")} |`,
    `| --- | ${result.runs.map(() => "---:").join(" | ")} |`,
    ...result.trend.map(({ criterion, counts }) => `| ${cell(criterion)} | ${counts.map((count) => (count === null ? GAP_CELL : String(count))).join(" | ")} |`),
  ];
}

function section(title: string, items: string[]): string[] {
  return items.length === 0 ? [] : [`**${title} (${items.length})**`, "", ...items, ""];
}

/** The text of a watch result, scrubbed, with no trailing newline. */
export function watchText(result: WatchResult): string {
  if (isQuiet(result)) return scrubDocument(quietLine(result));

  const confirmed = result.newConfirmed > 0 ? `${result.newConfirmed} new confirmed finding${result.newConfirmed === 1 ? "" : "s"}` : "no new confirmed finding";
  const line = (entry: WatchedFinding, tail = "") => findingLine(entry, tail);
  const lines = [
    `### Ally AI watch: ${confirmed} in ${inert(result.latest)}`,
    "",
    ...(result.baseline ? [`Since ${inert(sinceRun(result))}, over the last ${result.runs.length} runs.`] : [`${NO_BASELINE}.`]),
    "",
    `New ${result.new.length}, fixed ${result.fixed.length}, still open ${result.stillOpen.length}, flaky ${result.flaky.length}, not checked ${result.notChecked.length}.`,
    "",
    ...section("New", result.new.map((entry) => line(entry))),
    ...section("Fixed", result.fixed.map((entry) => line(entry))),
    ...section("Not checked, so not counted as fixed", result.notChecked.map((entry) => line(entry, `: ${inert(entry.reason, 300)}`))),
    ...section("Flaky, so it sets no exit code", result.flaky.map((entry) => line(entry, `; ${sightings(entry.states)}`))),
    ...section("Runs that couldn't be read, so not counted", result.gaps.map(({ run, reason }) => `- ${inert(run)}: ${inert(reason, 300)}`)),
    `**Confirmed findings per criterion** (${GAP_CELL}: the run didn't test the criterion, or couldn't be read)`,
    "",
    ...trendTable(result),
    "",
    STANDING_LINE,
  ];
  return scrubDocument(lines.join("\n"));
}
