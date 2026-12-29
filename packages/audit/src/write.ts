// Writes the report folder of a session: results.json (one entry per audit call), run-meta.json
// (with the model passes' cost once they ran), evidence/<call>/, and report.json and report.html
// built by `reporting` from those files, as
// `npm run report` builds them. A plain function has no end-of-test hook, so the whole report is
// rewritten after every call, each file atomically (a temp file, then a rename).

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildReport, HTML_FILE, readRun, reportSchema, RESULTS_FORMAT, RUN_META_FORMAT, renderHtml, type Report } from "@ally-ai/reporting";
import type { Environment } from "@ally-ai/shared";
import { knowledge } from "./knowledge.ts";
import { CASSETTE_FOLDER, type ModelCost } from "./model.ts";
import { NOTHING_TO_AUDIT, type AuditResult } from "./result.ts";
import { scrubDocument } from "./scrub.ts";

export const DEFAULT_REPORT_ROOT = "ally-ai-report";
export const RESULTS_FILE = "results.json";
export const REPORT_FILE = "report.json";
export const RUN_META_FILE = "run-meta.json";
export const UNIT_LABEL = "Audit call";

/** The evidence folder of a call is evidence/<flow id>; only these are ever removed. */
const CALL_FOLDER = /^audit-\d+$/;

export const NO_TEST_NAME =
  "audit needs a name for its report folder. Pass { name: \"...\" }, or call audit inside a Playwright Test test (@playwright/test), where the test's title is used.";

/** What names the report folder: the test, and the project and repeat it runs in. */
export interface TestIdentity {
  name: string;
  /** The Playwright project, so a browser or viewport matrix writes one folder per project. */
  project?: string;
  /** Playwright's repeat index under --repeat-each; 0 and absent add nothing. */
  repeatEachIndex?: number;
}

/** A folder name from free text: letters, digits, dot, dash and underscore. A short hash is added when the text had to change, so two names never meet. */
export function folderSegment(text: string): string {
  const slug = text
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80)
    .replace(/[-.]+$/g, "")
    .toLowerCase();
  if (slug === text && slug !== "") return slug;
  const hash = createHash("sha256").update(text).digest("hex").slice(0, 8);
  return slug === "" ? `test-${hash}` : `${slug}-${hash}`;
}

export function folderName(identity: TestIdentity): string {
  const parts = [folderSegment(identity.name)];
  if (identity.project) parts.push(folderSegment(identity.project));
  if (identity.repeatEachIndex) parts.push(`repeat-${identity.repeatEachIndex}`);
  return parts.join("--");
}

/** The shape of Playwright Test's TestInfo that the folder name needs. */
interface PlaywrightTestInfo {
  titlePath: string[];
  project?: { name?: string };
  repeatEachIndex?: number;
}

/**
 * The running Playwright Test test, or undefined when @playwright/test isn't installed or no test is
 * running. The module is optional: a variable specifier keeps it out of the type graph.
 */
export async function currentTestInfo(specifier = "@playwright/test"): Promise<PlaywrightTestInfo | undefined> {
  let module: { test?: { info?: () => PlaywrightTestInfo } };
  try {
    module = (await import(specifier)) as typeof module;
  } catch {
    return undefined;
  }
  try {
    return module.test?.info?.();
  } catch {
    return undefined; // test.info() throws outside a running test
  }
}

export interface FolderOptions {
  /** The test's name; by default the running Playwright Test test's title path. */
  name?: string;
  /** The folder report folders go in, resolved from the current directory. Default "ally-ai-report". */
  dir?: string;
}

/** ally-ai-report/<name>[--<project>]. Throws NO_TEST_NAME when no name is given or found. */
export async function reportFolder(options: FolderOptions, info?: PlaywrightTestInfo): Promise<string> {
  const test = info ?? (await currentTestInfo());
  const name = options.name ?? test?.titlePath.join(" > ");
  if (name === undefined || name.trim() === "") throw new Error(NO_TEST_NAME);
  const project = test?.project?.name;
  return resolve(options.dir ?? DEFAULT_REPORT_ROOT, folderName({ name, ...(project ? { project } : {}), ...(test?.repeatEachIndex ? { repeatEachIndex: test.repeatEachIndex } : {}) }));
}

let temps = 0;
/** Writes `file` whole or not at all: a reader never sees half a report. */
export function writeAtomic(file: string, content: string): void {
  const temp = `${file}.${process.pid}.${++temps}.tmp`;
  writeFileSync(temp, content);
  renameSync(temp, file);
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

interface CallEntry {
  call: number;
  empty: boolean;
  fixture: string;
  flows: AuditResult["flow"][];
  findings: AuditResult["findings"];
  testFailures: AuditResult["testFailures"];
  coverage: AuditResult["coverage"];
}

/** The report folder of one session. Owns the folder: what a previous run left there is removed first. */
export class ReportWriter {
  readonly folder: string;
  readonly runId: string;
  readonly htmlFile: string;
  private readonly calls: CallEntry[] = [];
  private environment: Environment | undefined;
  private cost: ModelCost | undefined;

  constructor(folder: string, runId: string) {
    this.folder = resolve(folder);
    this.runId = runId;
    this.htmlFile = join(this.folder, HTML_FILE);
    this.clear();
  }

  /** Where the evidence of one call goes. */
  evidenceRoot(flowId: string): string {
    if (!CALL_FOLDER.test(flowId)) throw new Error(`unexpected flow id ${flowId}`);
    return join(this.folder, "evidence", flowId);
  }

  private clear(): void {
    mkdirSync(this.folder, { recursive: true });
    for (const file of [RESULTS_FILE, RUN_META_FILE, REPORT_FILE, HTML_FILE]) rmSync(join(this.folder, file), { force: true });
    // The model answers of a previous run go too (cassettes/, written by the model port): this run
    // asks again and replays only its own answers.
    rmSync(join(this.folder, CASSETTE_FOLDER), { recursive: true, force: true });
    const evidence = join(this.folder, "evidence");
    let entries: string[] = [];
    try {
      entries = readdirSync(evidence);
    } catch {
      return;
    }
    for (const entry of entries) if (CALL_FOLDER.test(entry)) rmSync(join(evidence, entry), { recursive: true, force: true });
  }

  /** Adds one call and rewrites the folder. Synchronous, so two calls in flight never interleave a write. `cost` is what the run's model passes spent so far. */
  record(result: AuditResult, environment?: Environment, cost?: ModelCost): Report {
    const call = Number(result.flow.flowId.slice("audit-".length));
    this.calls.push({
      call,
      empty: result.state === "no_results",
      fixture: result.flow.flowId,
      flows: [result.flow],
      findings: result.findings,
      testFailures: result.testFailures,
      coverage: result.coverage,
    });
    this.calls.sort((a, b) => a.call - b.call);
    this.environment ??= environment;
    this.cost = cost ?? this.cost;
    return this.write();
  }

  private write(): Report {
    const fixtures = this.calls.map(({ fixture, flows, findings, testFailures, coverage }) => ({ fixture, flows, findings, testFailures, coverage }));
    // Scrubbed like the evidence (scrub.ts): results.json sits in the folder too.
    const resultsFile = join(this.folder, RESULTS_FILE);
    writeAtomic(resultsFile, json(scrubDocument({ format: RESULTS_FORMAT, runId: this.runId, fixtures })));
    writeAtomic(join(this.folder, RUN_META_FILE), json(scrubDocument({ format: RUN_META_FORMAT, runId: this.runId, ...(this.cost ? { cost: this.cost } : {}), ...(this.environment ? { environment: this.environment } : {}) })));

    let report = buildReport(readRun(resultsFile), { ledger: knowledge().criteria });
    // Every call found an empty page: say so, rather than "no failures found" over nothing.
    if (this.calls.every((entry) => entry.empty)) report = reportSchema.parse({ ...report, state: "no_results", stateMessage: NOTHING_TO_AUDIT });
    writeAtomic(join(this.folder, REPORT_FILE), json(report));
    writeAtomic(this.htmlFile, renderHtml(report, "", { unitLabel: UNIT_LABEL }));
    return report;
  }
}
