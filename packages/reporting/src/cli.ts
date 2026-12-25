// npm run report -- <results.json> [--out <file>]
// Writes report.json next to the results file (or to --out). Exit 0 on success, 1 on bad input.

import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildReport } from "./build.ts";
import { InputError, readRun } from "./read.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const [resultsFile, ...extra] = positionals;
if (!resultsFile || extra.length > 0) {
  console.error("usage: npm run report -- <results.json> [--out <report.json>]");
  process.exit(1);
}

try {
  const report = buildReport(readRun(resultsFile));
  const outFile = resolve(values.out ?? join(dirname(resolve(resultsFile)), "report.json"));
  writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
  const s = report.summary;
  console.log(`${report.stateMessage}`);
  console.log(`confirmed ${s.confirmed}, suspected ${s.suspected}, inconclusive ${s.inconclusive}, test failures ${s.testFailures}; flows ${s.flowsCompleted}/${s.flowsTotal} completed`);
  for (const warning of report.warnings) console.warn(`warning: ${warning}`);
  console.log(`wrote ${outFile}`);
} catch (error) {
  if (error instanceof InputError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
