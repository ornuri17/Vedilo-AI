// npm run fixtures:run -- [--viewport 1280x800 | --state <id>] [--out runs/<id>/results.json]
//                         [--only id,id] [--planner discovery|reference] [--jobs 4]
//                         [--page-limit 300]
//
// Runs the generic harness on every page in the fixture suite, judges the observations with the
// checks (the model pass replays its cassettes by default) and writes a milestone 1 results file.
// The plan comes from discovery with the kb/patterns entries unless --planner reference asks for
// the frozen milestone 3 reference planner (planner.ts).
// Fixture directories are enumerated and served page-only; the harness never reads what any page
// is expected to contain. Evidence goes next to the results file, under evidence/<page>/ (runs/ is
// never committed), and so does run-meta.json: the run's times, model cost and environment
// (run-meta.ts). --jobs pages run at once (pool.ts), each in its own browser context; the results
// file lists them in fixture order whatever order they finish in.
// --state runs every page in one of the named run states (RUN_STATES in @vedilo/shared) instead of a
// bare viewport, and records it in the results file and on the environment. A page that can't enter
// the state gets an environment_error test failure (state.ts). Which fixtures a state is scored on
// comes from `npm run bench -- states-for <id>`, passed here with --only, so the harness still never
// reads what any page is expected to contain.
// --page-limit is the most seconds one page may take (limit.ts). A page past it is stopped and named by
// fixture id and state; the other pages go on, and the run then exits non-zero without a results file.
// A model question with no answer (a missing, stale or invalid cassette in replay, a call past the cap
// or a failed live call) is named by fixture, rule and key, recorded in run-meta.json, and makes the run
// exit non-zero after it writes both files (issue #239). Record what it names (decisions 0012 and 0013).

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type BrowserContext } from "playwright";
import { fixtureIds, RESULTS_FORMAT, startFixtureServer } from "@vedilo/benchmark";
import { contextOptionsFor, LocalEvidenceStore, MEDIA_LAUNCH_ARGS } from "@vedilo/capture";
import { addLedgers, CHECKS, defaultModelPort, judge, NOT_TESTED, type LedgerSnapshot } from "@vedilo/judgment";
import { loadRules, loadSeverity } from "@vedilo/kb";
import type { Environment } from "@vedilo/shared";
import { DEFAULT_PAGE_LIMIT_S, mapPagesWithLimit, type PageLimitError } from "./limit.ts";
import { DEFAULT_JOBS } from "./pool.ts";
import { describeModelProblem, watchModelPort, writeRunMeta, type ModelProblem } from "./run-meta.ts";
import { DEFAULT_PLANNER, PLANNERS, runPage, type Planner } from "./run.ts";
import { enterState, stateArg, stateFailureEntry, StateNotReachedError } from "./state.ts";

const startedAt = new Date();
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const FIXTURES_DIR = join(ROOT, "fixtures");

const { values } = parseArgs({
  options: {
    viewport: { type: "string" },
    state: { type: "string" },
    out: { type: "string" },
    only: { type: "string" },
    planner: { type: "string", default: DEFAULT_PLANNER },
    jobs: { type: "string", default: String(DEFAULT_JOBS) },
    "page-limit": { type: "string", default: String(DEFAULT_PAGE_LIMIT_S) },
  },
});

if (values.viewport !== undefined && values.state !== undefined) throw new Error("give --viewport or --state, not both");
const state = values.state === undefined ? undefined : stateArg(values.state);
const viewportArg = values.viewport ?? "1280x800";
const match = /^(\d+)x(\d+)$/.exec(viewportArg);
if (!state && !match) throw new Error(`--viewport must look like 1280x800, not ${viewportArg}`);
// A state's size and zoom are set when its context opens; the rest is applied to each page (enterState).
const contextOptions = state ? contextOptionsFor(state) : { viewport: { width: Number(match![1]), height: Number(match![2]) } };
const viewport = contextOptions.viewport!;
if (!(PLANNERS as readonly string[]).includes(values.planner ?? "")) throw new Error(`--planner must be ${PLANNERS.join(" or ")}, not ${values.planner}`);
const planner = values.planner as Planner;
if (!/^[1-9]\d*$/.test(values.jobs ?? "")) throw new Error(`--jobs must be a whole number of at least 1, not ${values.jobs}`);
const jobs = Number(values.jobs);
const pageLimitArg = values["page-limit"] ?? "";
if (!/^\d+(\.\d+)?$/.test(pageLimitArg) || Number(pageLimitArg) <= 0) throw new Error(`--page-limit must be a number of seconds above 0, not ${pageLimitArg}`);
const pageLimitMs = Number(pageLimitArg) * 1000;
const outFile = resolve(values.out ?? join(ROOT, "runs", `run-${state?.id ?? viewportArg}`, "results.json"));
const runId = basename(dirname(outFile)).replace(/[^A-Za-z0-9._-]/g, "-");

const loaded = loadRules(join(ROOT, "kb", "rules"));
if (loaded.issues.length > 0) throw new Error(`the rules don't load:\n${loaded.issues.map((issue) => `${issue.file}: ${issue.message}`).join("\n")}`);
const rules = loaded.registry;
const severityLoad = loadSeverity(join(ROOT, "kb", "severity"), rules);
if (!severityLoad.ok) throw new Error(`the severity map doesn't load:\n${severityLoad.issues.join("\n")}`);

const only = values.only ? new Set(values.only.split(",").map((id) => id.trim())) : undefined;
const pages = fixtureIds(FIXTURES_DIR).filter((id) => !only || only.has(id));

const server = await startFixtureServer(FIXTURES_DIR);
// MEDIA_LAUNCH_ARGS lets Chromium list a file's audio and video tracks, so the media facts can tell
// whether a video has sound (decision #172). Without it a video with no sound reads unknown.
// AUTOPLAY_POLICY lets a page's media autoplay with sound, as a browser that allows it would, so a
// fixture's autoplaying audio plays and 1.4.2 is judged, not read as blocked (issue #201). It is a
// launch option: no page script is run to start the media.
const AUTOPLAY_POLICY = "--autoplay-policy=no-user-gesture-required";
const browser = await chromium.launch({ args: [...MEDIA_LAUNCH_ARGS, AUTOPLAY_POLICY] });
const environment: Environment = { browser: `chromium ${browser.version()}`, userAgent: "", viewport, locale: "en-US", timezone: "UTC", featureFlags: [], ...(state ? { state } : {}) };
let runs: ({ entry: unknown; ledger: LedgerSnapshot; modelProblems: ModelProblem[] } | undefined)[];
let stopped: PageLimitError[];
const reportStopped = (error: PageLimitError) => {
  console.error(error.message);
  // An annotation on the CI run, so the stopped page shows on the run's summary and not only in its log.
  if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=Page limit::${error.message}`);
};
try {
  ({ results: runs, stopped } = await mapPagesWithLimit(pages, { jobs, at: state?.id ?? viewportArg, limitMs: pageLimitMs, onStopped: reportStopped }, async (id, signal) => {
    const started = Date.now();
    // A page stopped at the limit has its contexts closed, so its probes end instead of running on.
    const open = async () => {
      signal.throwIfAborted();
      const context: BrowserContext = await browser.newContext({ ...contextOptions, locale: "en-US", timezoneId: "UTC" });
      const closeOnStop = () => void context.close().catch(() => undefined);
      signal.addEventListener("abort", closeOnStop, { once: true });
      const close = () => {
        signal.removeEventListener("abort", closeOnStop);
        return context.close();
      };
      try {
        await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
        const page = await context.newPage();
        if (!environment.userAgent) environment.userAgent = await page.evaluate(() => navigator.userAgent);
        await page.goto(server.pageUrl(id));
        if (state) await enterState(page, state);
        return { page, close };
      } catch (error) {
        await close().catch(() => undefined);
        throw error;
      }
    };
    const evidence = new LocalEvidenceStore(join(dirname(outFile), "evidence", id), runId);
    let pageRun;
    try {
      pageRun = await runPage({ runId, open, evidence, environment, planner });
    } catch (error) {
      // The planner's first look at the page is outside every flow, so a page that can't enter the state stops here.
      if (!(error instanceof StateNotReachedError)) throw error;
      const ref = await evidence.putJson("computed_style", "state-check.json", { state: error.state, ...error.check });
      console.log(`${id}: ${error.message}, a test failure (${((Date.now() - started) / 1000).toFixed(1)} s)`);
      return { entry: stateFailureEntry(id, runId, error, [ref]), ledger: addLedgers(), modelProblems: [] };
    }
    // The plan and its approval, kept beside the evidence for review. Neither holds typed values.
    mkdirSync(join(dirname(outFile), "plans"), { recursive: true });
    writeFileSync(join(dirname(outFile), "plans", `${id}.json`), `${JSON.stringify({ plan: pageRun.plan, approval: pageRun.approval }, null, 2)}\n`);
    // The port judge would make for itself, one per page so the call cap stays per page; made here to
    // read its ledger and to note every question it couldn't answer.
    const { port: model, problems: modelProblems } = watchModelPort(defaultModelPort(), id);
    const { findings, coverage } = judge({ runId, observations: pageRun.observations, checks: CHECKS, rules, severity: severityLoad.map, model, notTested: NOT_TESTED });
    const failures = findings.filter((finding) => finding.verdict === "confirmed_failure" || finding.verdict === "suspected_failure").length;
    console.log(`${id}: ${pageRun.observations.length} observations, ${failures} failure findings, ${pageRun.testFailures.length} test failures (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    return { entry: { fixture: id, flows: pageRun.flows, findings, testFailures: pageRun.testFailures, coverage }, ledger: model.ledger(), modelProblems };
  }));
} finally {
  await browser.close();
  await server.close();
}
if (stopped.length > 0) {
  // No results file: a run that is missing pages must not be scored as if they had no findings.
  console.error(`${stopped.length} of ${pages.length} pages ran past the ${pageLimitMs / 1000} s page limit: ${stopped.map((error) => error.fixture).join(", ")}. No results file was written.`);
  // Exit now: a stopped page's own timers may still be pending, and nothing is left to wait for.
  process.exit(1);
}
const finishedAt = new Date();
const entries = runs.map((run) => run!.entry);
const ledgers = runs.map((run) => run!.ledger);
const modelProblems = runs.flatMap((run) => run!.modelProblems);

mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify({ format: RESULTS_FORMAT, runId, ...(state ? { state: state.id } : {}), fixtures: entries }, null, 2)}\n`);
console.log(`wrote ${outFile}`);
console.log(`wrote ${writeRunMeta(dirname(outFile), { runId, startedAt, finishedAt, ledgers, environment, modelProblems })}`);
if (modelProblems.length > 0) {
  // The results are written, so they can be read, but they hold inconclusive results where a recorded
  // answer should be: the run fails, naming each question, rather than being scored as if complete.
  const at = state?.id ?? viewportArg;
  for (const problem of modelProblems) {
    console.error(`${describeModelProblem(problem)} at ${at}`);
    if (process.env.GITHUB_ACTIONS === "true") console.log(`::error title=Model answer::${describeModelProblem(problem)} at ${at}`);
  }
  console.error(`${modelProblems.length} model question(s) at ${at} got no answer. Record them with VEDILO_JUDGMENT_MODEL=record (decisions 0012 and 0013); a cassette is never edited by hand.`);
  process.exitCode = 1;
}
