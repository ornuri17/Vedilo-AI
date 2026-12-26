// npm run report -- <results.json> [--out <file>]
// Writes report.json and report.html next to the results file (or next to --out). Exit 0 on success, 1 on bad input.
// The HTML links evidence by relative path, so open it with the evidence folder beside it.

import { writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { buildReport } from "./build.ts";
import { HTML_FILE, renderHtml } from "./html.ts";
import { InputError, readRun } from "./read.ts";

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" } } });
const [resultsFile, ...extra] = positionals;
if (!resultsFile || extra.length > 0) {
  console.error("usage: npm run report -- <results.json> [--out <report.json>]");
  process.exit(1);
}

try {
  const report = buildReport(readRun(resultsFile));
  const runDir = dirname(resolve(resultsFile));
  const outFile = resolve(values.out ?? join(runDir, "report.json"));
  writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
  const htmlFile = join(dirname(outFile), HTML_FILE);
  writeFileSync(htmlFile, renderHtml(report, relative(dirname(htmlFile), runDir).split(sep).join("/")));
  const s = report.summary;
  console.log(`${report.stateMessage}`);
  console.log(`confirmed ${s.confirmed}, suspected ${s.suspected}, inconclusive ${s.inconclusive}, test failures ${s.testFailures}; flows ${s.flowsCompleted}/${s.flowsTotal} completed`);
  for (const warning of report.warnings) console.warn(`warning: ${warning}`);
  console.log(`wrote ${outFile}`);
  console.log(`wrote ${htmlFile}`);
} catch (error) {
  if (error instanceof InputError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
