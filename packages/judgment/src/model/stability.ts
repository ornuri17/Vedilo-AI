// The stability table for the model rules (milestone 4 exit bar): each recorded question was asked
// again with `judge:record --repeat`, and each extra answer is compared with the cassette's, which is
// the answer CI replays. Only the verdict word counts; reasons may differ.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CassetteStore } from "./cassettes.ts";
import { requestKey, scrubRequest } from "./key.ts";
import type { RecordJob } from "./recorder.ts";
import type { ModelAnswer } from "./types.ts";

export interface StabilityRow {
  ruleId: string;
  key: string;
  questions: number;
  /** Extra answers in the stability record. */
  samples: number;
  /** Question answers, one per question per sample. */
  checks: number;
  /** Of those, the ones with the cassette's verdict. */
  same: number;
  /** Questions whose every sample has the cassette's verdict. */
  steadyQuestions: number;
  /** One line per question that changed: `id: recorded -> sample, sample, …`. */
  changes: string[];
  /** Why the row can't be measured: no cassette, or fewer samples than asked. */
  problem?: string;
}

export interface StabilityTable {
  rows: StabilityRow[];
  /** Every request has a cassette and at least the minimum samples. */
  complete: boolean;
}

function readSamples(dir: string, ruleId: string, key: string): ModelAnswer[] {
  const file = join(dir, ruleId, `${key}.json`);
  if (!existsSync(file)) return [];
  const record = JSON.parse(readFileSync(file, "utf8")) as { format?: string; key?: string; samples?: { answer: ModelAnswer }[] };
  if (record.format !== "ally-ai.model-stability/v1" || record.key !== key || !Array.isArray(record.samples)) throw new Error(`${file}: not a stability record for its key`);
  return record.samples.map((sample) => sample.answer);
}

/** One row per job, in job order. A job with no cassette or too few samples is a row with a problem, never left out. */
export function stabilityTable(options: { jobs: RecordJob[]; modelId: string; cassettes: CassetteStore; stabilityDir: string; minSamples: number }): StabilityTable {
  const rows = options.jobs.map(({ request }): StabilityRow => {
    const key = requestKey(options.modelId, scrubRequest(request));
    const row: StabilityRow = { ruleId: request.ruleId, key, questions: request.questions.length, samples: 0, checks: 0, same: 0, steadyQuestions: 0, changes: [] };
    const read = options.cassettes.read(request.ruleId, key);
    if (!read.found || !("cassette" in read)) return { ...row, problem: read.found ? read.invalid : "no cassette" };
    const samples = readSamples(options.stabilityDir, request.ruleId, key);
    row.samples = samples.length;
    for (const recorded of read.cassette.answer.answers) {
      const verdicts = samples.map((sample) => sample.answers.find((item) => item.id === recorded.id)?.verdict ?? "missing");
      const same = verdicts.filter((verdict) => verdict === recorded.verdict).length;
      row.checks += verdicts.length;
      row.same += same;
      if (same === verdicts.length && verdicts.length > 0) row.steadyQuestions += 1;
      else if (verdicts.length > 0) row.changes.push(`${recorded.id}: ${recorded.verdict} -> ${verdicts.join(", ")}`);
    }
    if (samples.length < options.minSamples) row.problem = `${samples.length} of ${options.minSamples} samples`;
    return row;
  });
  return { rows, complete: rows.every((row) => !row.problem) };
}

const percent = (part: number, whole: number) => (whole === 0 ? "–" : `${((100 * part) / whole).toFixed(1)}%`);

/** The table as Markdown: one line per rule and a total, then every change and every problem. */
export function stabilityMarkdown(table: StabilityTable, minSamples: number): string {
  const rules = [...new Set(table.rows.map((row) => row.ruleId))];
  const sum = (rows: StabilityRow[]) => ({
    requests: rows.length,
    questions: rows.reduce((total, row) => total + row.questions, 0),
    steady: rows.reduce((total, row) => total + row.steadyQuestions, 0),
    checks: rows.reduce((total, row) => total + row.checks, 0),
    same: rows.reduce((total, row) => total + row.same, 0),
  });
  const line = (name: string, rows: StabilityRow[]) => {
    const total = sum(rows);
    return `| ${name} | ${total.requests} | ${total.questions} | ${total.same}/${total.checks} ${percent(total.same, total.checks)} | ${total.steady}/${total.questions} |`;
  };
  const out = [
    `Each question was asked ${minSamples} more times with \`judge:record --repeat ${minSamples}\`. A check is one question in one of those runs; it is the same when its verdict is the cassette's.`,
    "",
    "| Rule | Requests | Questions | Same verdict as the cassette | Questions with every run the same |",
    "| --- | --- | --- | --- | --- |",
    ...rules.map((rule) => line(`\`${rule}\``, table.rows.filter((row) => row.ruleId === rule))),
    line("All", table.rows),
    "",
  ];
  const changed = table.rows.filter((row) => row.changes.length > 0);
  if (changed.length > 0) {
    out.push("Changed verdicts (cassette verdict, then each run's):", "");
    for (const row of changed) for (const change of row.changes) out.push(`- \`${row.ruleId}\` ${row.key.slice(0, 12)} ${change}`);
    out.push("");
  } else if (sum(table.rows).checks > 0) out.push("No verdict changed.", "");
  const problems = table.rows.filter((row) => row.problem);
  if (problems.length > 0) {
    out.push("Not measured:", "");
    for (const row of problems) out.push(`- \`${row.ruleId}\` ${row.key.slice(0, 12)}: ${row.problem}`);
  }
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}
