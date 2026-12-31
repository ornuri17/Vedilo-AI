// npm run site -- <loopback url> [--out <new folder>] [--max-pages <n>]
//
// Runs a whole loopback site (run.ts): crawls it, groups its pages into templates, tests each page
// with its plan, compares the pages and folds a repeated defect into one finding with its pages, then
// writes site-results.json and the evidence into a new folder (runs/<run id>/ by default, the run id
// being site-<UTC time>; runs/ is never committed). A URL that isn't loopback is refused before any
// request. Exits 0 when the results are written, 1 when they are written but the run found pages and
// tested none of them (decision #232), and 2 when the URL, the options or the folder are refused.

import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkStartUrl, defaultRunId, runSite, type SiteRun, type SiteRunOptions } from "./run.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export const EXIT = { done: 0, untested: 1, refused: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const USAGE = "usage: npm run site -- <loopback url> [--out <new folder>] [--max-pages <n>]";

export interface Output {
  out(line: string): void;
  err(line: string): void;
}
const consoleOutput: Output = { out: (line) => console.log(line), err: (line) => console.error(line) };

/** "N of M pages tested, K templates" (decision 0043, point 8). */
export function coverageLine({ results }: Pick<SiteRun, "results">): string {
  const { pagesTested, pagesFound, templates } = results.coverage;
  return `${pagesTested} of ${pagesFound} pages tested, ${templates} template${templates === 1 ? "" : "s"}`;
}

export async function main(argv: string[], output: Output = consoleOutput, run: (url: string, options: SiteRunOptions) => Promise<SiteRun> = runSite): Promise<ExitCode> {
  let values: { out?: string | undefined; "max-pages"?: string | undefined };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({ args: argv, options: { out: { type: "string" }, "max-pages": { type: "string" } }, allowPositionals: true, strict: true }));
  } catch (error) {
    output.err(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return EXIT.refused;
  }
  const [url, ...extra] = positionals;
  if (url === undefined || extra.length > 0) {
    output.err(USAGE);
    return EXIT.refused;
  }
  // Before anything is opened or requested.
  const checked = checkStartUrl(url);
  if (!checked.ok) {
    output.err(`refusing ${url}: ${checked.reason}`);
    return EXIT.refused;
  }
  // One id names the run and its default folder.
  const runId = defaultRunId();
  const options: SiteRunOptions = { out: values.out ?? join(ROOT, "runs", runId), runId };
  if (values["max-pages"] !== undefined) {
    const maxPages = Number(values["max-pages"]);
    if (!Number.isInteger(maxPages) || maxPages < 1) {
      output.err(`--max-pages must be a whole number of at least 1 (at most 100 are fetched), not ${values["max-pages"]}`);
      return EXIT.refused;
    }
    options.maxPages = maxPages;
  }
  let result: SiteRun;
  try {
    result = await run(checked.url.href, options);
  } catch (error) {
    output.err(error instanceof Error ? error.message.split("\n")[0]! : String(error));
    return EXIT.refused;
  }
  const { findings, siteFindings = [], pages } = result.results;
  const failures = pages.reduce((total, page) => total + (page.test?.testFailures.length ?? 0), 0);
  output.out(`Wrote ${result.file ?? "nothing"}: ${coverageLine(result)}; ${findings.length} findings, ${siteFindings.length} site findings, ${failures} test failures.`);
  // Pages found and none tested is a run that didn't do its job, so a script calling it must see that.
  // A run that found no page keeps exit 0.
  const { pagesFound, pagesTested } = result.results.coverage;
  if (pagesFound > 0 && pagesTested === 0) {
    output.err(`No page of the ${pagesFound} found was tested: their test failures say why.`);
    return EXIT.untested;
  }
  return EXIT.done;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(EXIT.refused);
    },
  );
}
