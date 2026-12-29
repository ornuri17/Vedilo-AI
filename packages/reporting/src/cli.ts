// npm run report -- <results.json> [--out <file>]
// npm run report -- --site <site-results.json> [--out <file>]
// Writes report.json and report.html next to the results file (or next to --out); with --site,
// site-report.json and site-report.html from a site run's results (decision 0061). Exit 0 on
// success, 1 on bad input. The HTML links evidence by relative path, so open it with the evidence
// folder beside it. The criteria ledger comes from the repo's own kb/criteria and kb/rules (decision 0041).

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadRules, type RuleRegistry } from "@ally-ai/kb";
import { buildReport } from "./build.ts";
import { HTML_FILE, SITE_HTML_FILE, renderHtml, renderSiteHtml } from "./html.ts";
import { ledgerSummary } from "./ledger.ts";
import { ledgerInputFrom } from "./ledger-input.ts";
import { InputError, readRun } from "./read.ts";
import { SITE_REPORT_FILE, buildSiteReport } from "./site.ts";

const KB_DIR = fileURLToPath(new URL("../../../kb/", import.meta.url));
const USAGE = "usage: npm run report -- [--site] <results.json> [--out <report.json>]";

/** The repo's rules, or an error naming every file that doesn't load. */
function repoRules(): RuleRegistry {
  const rules = loadRules(join(KB_DIR, "rules"));
  if (rules.issues.length > 0) throw new InputError(`the rules in ${join(KB_DIR, "rules")} don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  return rules.registry;
}

/** Whether `ref` names a file under the run's evidence folder; a ref can't point outside it. */
function evidenceIn(root: string): (ref: string) => boolean {
  return (ref) => {
    const file = resolve(root, ref);
    if (!file.startsWith(root + sep)) return false;
    try {
      return statSync(file).isFile();
    } catch {
      return false;
    }
  };
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new InputError(`can't read ${file}: ${(error as Error).message}`);
  }
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" }, site: { type: "boolean" } } });
const [resultsFile, ...extra] = positionals;
if (!resultsFile || extra.length > 0) {
  console.error(USAGE);
  process.exit(1);
}

try {
  const rules = repoRules();
  const ledger = ledgerInputFrom(join(KB_DIR, "criteria"), rules, InputError);
  const runDir = dirname(resolve(resultsFile));
  if (values.site) {
    const report = buildSiteReport(readJson(resolve(resultsFile)), { rules, ledger, evidenceExists: evidenceIn(join(runDir, "evidence")) });
    const outFile = resolve(values.out ?? join(runDir, SITE_REPORT_FILE));
    writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    const htmlFile = join(dirname(outFile), SITE_HTML_FILE);
    writeFileSync(htmlFile, renderSiteHtml(report, relative(dirname(htmlFile), runDir).split(sep).join("/")));
    const s = report.summary;
    console.log(report.stateMessage);
    console.log(`confirmed ${s.confirmed}, suspected ${s.suspected}, inconclusive ${s.inconclusive}, site-level ${s.siteSuspected}, test failures ${s.testFailures}`);
    if (report.ledger) console.log(`criteria ledger: ${ledgerSummary(report.ledger)}`);
    for (const warning of report.warnings) console.warn(`warning: ${warning}`);
    console.log(`wrote ${outFile}`);
    console.log(`wrote ${htmlFile}`);
  } else {
    const report = buildReport(readRun(resultsFile), { ledger });
    const outFile = resolve(values.out ?? join(runDir, "report.json"));
    writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
    const htmlFile = join(dirname(outFile), HTML_FILE);
    writeFileSync(htmlFile, renderHtml(report, relative(dirname(htmlFile), runDir).split(sep).join("/")));
    const s = report.summary;
    console.log(`${report.stateMessage}`);
    console.log(`confirmed ${s.confirmed}, suspected ${s.suspected}, inconclusive ${s.inconclusive}, test failures ${s.testFailures}; flows ${s.flowsCompleted}/${s.flowsTotal} completed`);
    if (report.ledger) console.log(`criteria ledger: ${ledgerSummary(report.ledger)}`);
    for (const warning of report.warnings) console.warn(`warning: ${warning}`);
    console.log(`wrote ${outFile}`);
    console.log(`wrote ${htmlFile}`);
  }
} catch (error) {
  if (error instanceof InputError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
