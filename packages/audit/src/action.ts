// The logic of the GitHub Action (action.yml at the repo root): run the team's tests that call
// audit() on the pull request's base commit and on the pull request, compare the two report
// folders (compareRuns), and publish the comparison as the pull request's one comment (pr-text.ts,
// github.ts). action.yml is only the three steps that call this file:
//
//   fetch    makes the base commit available, with the token, as `git fetch --depth=1` (ci.yml does
//            the same). It runs no code from the pull request.
//   tests    adds a git worktree for the base commit outside the checkout, runs `setup` and
//            `command` there, then again in the pull request's checkout. It has no token, and the
//            team's commands get an environment with every token variable taken out.
//   publish  compares, publishes with the token, and exits with compare's code: 0 with no new
//            confirmed finding (or no baseline), 1 with one, 2 when the pull request's run wrote no
//            report or the base couldn't be fetched. The team's own exit codes are shown in the
//            comment but don't decide the check: their assertNoConfirmed() also fails on findings
//            that were there before the pull request.
//
// The steps share a state file under $RUNNER_TEMP. It holds no token, no page text and no output of
// the team's commands, only commit ids, exit codes and our own reasons. Our text names the base
// commit by a slot that publish fills in after its scrub (ActionState.slot).
//
// npx tsx packages/audit/src/action.ts <fetch|tests|publish>

import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { randomInt } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { STANDING_LINE } from "@ally-ai/reporting";
import { compareRuns, EXIT, readReports, type ExitCode, type ReadReports } from "./cli.ts";
import { fillCommitIds, publish, publishedText, type Fetch, type Published } from "./github.ts";
import { inert, PR_MARKER, prText } from "./pr-text.ts";
import { displayPath } from "./result.ts";
import { scrubDocument } from "./scrub.ts";
import { DEFAULT_REPORT_ROOT, writeAtomic } from "./write.ts";

export type Env = Readonly<Record<string, string | undefined>>;

/** The action's inputs, as action.yml hands them to each step. */
export const INPUT_ENV = { command: "ALLY_AI_COMMAND", setup: "ALLY_AI_SETUP", reportFolder: "ALLY_AI_REPORT_FOLDER", token: "ALLY_AI_GITHUB_TOKEN" } as const;
export const STATE_FOLDER = "ally-ai-action";
export const STATE_FILE = "state.json";
export const NO_REPORT_HEADING = "### Ally AI: no result";

/**
 * Variables the team's commands never get, whatever the workflow put in the job's env: the tokens
 * GitHub's tools read, the action's own token input, the runner's cache and artifact token and the
 * OIDC token request. Every INPUT_ variable goes too.
 */
export const TOKEN_VARIABLES = [
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  INPUT_ENV.token,
  "ACTIONS_RUNTIME_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_URL",
] as const;

export interface ActionOptions {
  /** process.env by default. */
  env?: Env;
  /** The pull request's checkout: GITHUB_WORKSPACE, else the current directory. */
  checkout?: string;
  /** Where the team's commands and git write their output: the job log by default. */
  stdio?: "inherit" | "ignore";
  /** For publish: Node's fetch by default. */
  fetch?: Fetch;
  /** One line of our own for the job log. */
  log?: (line: string) => void;
}

/** One checkout's run: each exit code, null when the command was killed by a signal; absent when it didn't run. */
export interface RunRecord {
  setup?: number | null;
  command?: number | null;
  /** Why the run didn't happen or stopped early, in our words. */
  reason?: string;
}

export interface ActionState {
  /**
   * Where our own text names the base commit. The scrub would mask an all-digit short id (1 in
   * about 27) as a one-time code, so the text holds this slot and publish puts the id in after its
   * scrub. Random letters, made by the fetch step: page text can't hold it.
   */
  slot?: string;
  /** The base commit; with a reason when it can't be used. */
  base: { sha: string } | { reason: string; sha?: string };
  runs?: { reportFolder: string; worktree?: string; base: RunRecord; head: RunRecord };
}

// ----- inputs and state ---------------------------------------------------------------------

/** A report folder input is a plain path inside the checkout: the folder is emptied before each run. */
export function reportFolderInput(value: string | undefined): { ok: true; folder: string } | { ok: false; reason: string } {
  const raw = (value ?? "").trim() || DEFAULT_REPORT_ROOT;
  const folder = posix.normalize(raw.replace(/\\/g, "/")).replace(/\/+$/, "");
  if (isAbsolute(raw) || folder === "" || folder === "." || folder === ".." || folder.startsWith("../") || folder.split("/").includes(".git")) {
    return { ok: false, reason: `report-folder must be a folder inside the checkout, such as ${DEFAULT_REPORT_ROOT}` };
  }
  return { ok: true, folder };
}

const stateDir = (env: Env) => join(env.RUNNER_TEMP || tmpdir(), STATE_FOLDER);
const statePath = (env: Env) => join(stateDir(env), STATE_FILE);

function readState(env: Env): ActionState | undefined {
  try {
    return JSON.parse(readFileSync(statePath(env), "utf8")) as ActionState;
  } catch {
    return undefined;
  }
}

function writeState(env: Env, state: ActionState): void {
  mkdirSync(stateDir(env), { recursive: true });
  writeAtomic(statePath(env), `${JSON.stringify(state, null, 2)}\n`);
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The pull request's base commit from the event payload, or why there is none. */
export function baseCommit(env: Env): { sha: string } | { reason: string } {
  if (!env.GITHUB_EVENT_PATH) return { reason: "GITHUB_EVENT_PATH isn't set" };
  let payload: unknown;
  try {
    payload = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  } catch {
    return { reason: "the event payload can't be read" };
  }
  const pull = (payload as { pull_request?: { base?: { sha?: unknown } } } | null)?.pull_request;
  if (!pull || typeof pull !== "object") return { reason: "the event isn't a pull request; run the action on `pull_request`" };
  const sha = pull.base?.sha;
  return typeof sha === "string" && SHA.test(sha) ? { sha } : { reason: "the event's pull request has no base commit" };
}

const short = (sha: string) => sha.slice(0, 7);

/** A slot for the base commit's short id: 12 random letters in ⟦ ⟧, which the scrub leaves alone. */
export const newSlot = () => `⟦commit ${Array.from({ length: 12 }, () => String.fromCharCode(97 + randomInt(26))).join("")}⟧`;

/** Where the base commit goes in our own text: its slot, filled in after the scrub, or the id itself in a log line. */
const baseRef = (state: Pick<ActionState, "slot">, sha: string) => state.slot ?? short(sha);

/** The environment for the team's commands: the job's, with every token variable taken out. */
export function teamEnv(env: Env): Record<string, string> {
  const drop = new Set<string>(TOKEN_VARIABLES);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || drop.has(name.toUpperCase()) || name.toUpperCase().startsWith("INPUT_")) continue;
    out[name] = value;
  }
  return out;
}

// ----- processes ----------------------------------------------------------------------------

function git(args: string[], cwd: string, options: ActionOptions, env: Record<string, string | undefined> = { ...(options.env ?? process.env) }) {
  // Never wait for a password on a private repository: fail and say so.
  return spawnSync("git", args, { cwd, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, stdio: ["ignore", options.stdio ?? "inherit", options.stdio ?? "inherit"] });
}

/** Runs one of the team's commands as a `run:` step would: bash, stopping at the first failing command. */
function shell(command: string, cwd: string, env: Record<string, string>, options: ActionOptions): number | null {
  const spawn: SpawnSyncOptions = { cwd, env, stdio: ["ignore", options.stdio ?? "inherit", options.stdio ?? "inherit"] };
  const child = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", command], spawn);
  if (child.error) return 127;
  return child.status;
}

// ----- step 1: fetch ------------------------------------------------------------------------

/**
 * Makes the base commit available in the checkout. A commit that is already there (a checkout with
 * `fetch-depth: 0` or 2) needs nothing. Otherwise it is fetched with depth 1, first as the checkout's
 * remote allows (a public repository, or credentials that checkout kept), then once more with the
 * token. The token reaches only that git process, through GIT_CONFIG_* variables, so it is never in
 * a command line or in .git/config.
 */
export function fetchBase(options: ActionOptions = {}): number {
  const env = options.env ?? process.env;
  const checkout = options.checkout ?? env.GITHUB_WORKSPACE ?? process.cwd();
  const log = options.log ?? console.log;
  const base = baseCommit(env);
  const slot = newSlot();
  if ("reason" in base) {
    writeState(env, { slot, base });
    log(`Ally AI: no base commit: ${base.reason}`);
    return 0;
  }
  if (git(["cat-file", "-e", `${base.sha}^{commit}`], checkout, { ...options, stdio: "ignore" }).status === 0) {
    writeState(env, { slot, base });
    return 0;
  }
  const fetchArgs = ["-c", "protocol.version=2", "fetch", "--no-tags", "--no-recurse-submodules", "--depth=1", "origin", base.sha];
  let fetched = git(fetchArgs, checkout, options).status === 0;
  const token = env[INPUT_ENV.token];
  if (!fetched && token) {
    const server = (env.GITHUB_SERVER_URL || "https://github.com").replace(/\/+$/, "");
    const header = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    const withToken = { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `http.${server}/.extraheader`, GIT_CONFIG_VALUE_0: header };
    fetched = git(fetchArgs, checkout, options, withToken).status === 0;
  }
  writeState(env, { slot, base: fetched ? base : { sha: base.sha, reason: `the base commit ${slot} couldn't be fetched from origin` } });
  if (!fetched) log(`Ally AI: the base commit ${short(base.sha)} couldn't be fetched from origin`);
  return 0;
}

// ----- step 2: tests ------------------------------------------------------------------------

/** Empties the report folder, then runs setup and command in one checkout. */
function runOne(dir: string, reportFolder: string, command: string, setup: string, env: Record<string, string>, options: ActionOptions): RunRecord {
  rmSync(join(dir, reportFolder), { recursive: true, force: true });
  const record: RunRecord = {};
  if (setup) {
    record.setup = shell(setup, dir, env, options);
    if (record.setup !== 0) return { ...record, reason: `setup exited ${record.setup ?? "on a signal"}, so the tests weren't run` };
  }
  record.command = shell(command, dir, env, options);
  return record;
}

/**
 * Runs the team's tests on the base commit, in a worktree outside the checkout, then in the pull
 * request's checkout. The base runs first, before any of the pull request's code has run. It exits
 * 0 unless the state can't be written: what went wrong is the publish step's to report.
 */
export function runTests(options: ActionOptions = {}): number {
  const env = options.env ?? process.env;
  const checkout = resolve(options.checkout ?? env.GITHUB_WORKSPACE ?? process.cwd());
  const log = options.log ?? console.log;
  const state: ActionState = readState(env) ?? { base: { reason: "the fetch step didn't run" } };
  const folder = reportFolderInput(env[INPUT_ENV.reportFolder]);
  const command = (env[INPUT_ENV.command] ?? "").trim();
  const setup = (env[INPUT_ENV.setup] ?? "").trim();
  if (!folder.ok || !command) {
    const reason = folder.ok ? "the command input is empty" : folder.reason;
    writeState(env, { ...state, runs: { reportFolder: DEFAULT_REPORT_ROOT, base: { reason }, head: { reason } } });
    return 0;
  }
  const childEnv = teamEnv(env);

  let base: RunRecord = { reason: "reason" in state.base ? state.base.reason : "not run" };
  let worktree: string | undefined;
  if (!("reason" in state.base)) {
    worktree = join(stateDir(env), "base");
    rmSync(worktree, { recursive: true, force: true });
    git(["worktree", "prune"], checkout, { ...options, stdio: "ignore" });
    const added = git(["worktree", "add", "--force", "--detach", worktree, state.base.sha], checkout, options);
    if (added.status === 0) {
      log(`Ally AI: running the tests on the base commit ${short(state.base.sha)}`);
      base = runOne(worktree, folder.folder, command, setup, childEnv, options);
    } else {
      base = { reason: `a worktree for the base commit ${baseRef(state, state.base.sha)} couldn't be added` };
    }
  }
  log("Ally AI: running the tests on the pull request");
  const head = runOne(checkout, folder.folder, command, setup, childEnv, options);
  writeState(env, { ...state, runs: { reportFolder: folder.folder, ...(worktree ? { worktree } : {}), base, head } });
  return 0;
}

// ----- step 3: publish ----------------------------------------------------------------------

const exitWords = (code: number | null | undefined) => (code === undefined ? "didn't run" : code === null ? "were stopped by a signal" : `exited ${code}`);

/** The lines about the team's own runs: what each exited, and why one didn't run. Our own words only. */
export function runNotes(state: ActionState): string[] {
  const runs = state.runs;
  if (!runs) return [];
  const baseName = state.base.sha ? `the base (${baseRef(state, state.base.sha)})` : "the base";
  const notes = [
    `Your tests ${exitWords(runs.base.command)} on ${baseName} and ${exitWords(runs.head.command)} on this pull request. Their exit code doesn't decide this check: a new confirmed finding does.`,
  ];
  if (runs.base.reason) notes.push(`On the base: ${runs.base.reason}.`);
  if (runs.head.reason) notes.push(`On this pull request: ${runs.head.reason}.`);
  return notes;
}

/** The text when there is nothing to compare: the reason, the run notes, the standing line and the marker. */
export function noResultText(reason: string, notes: readonly string[]): string {
  return scrubDocument([NO_REPORT_HEADING, "", `${reason}.`, "", ...notes.flatMap((note) => [note, ""]), STANDING_LINE, PR_MARKER, ""].join("\n"));
}

/** The base commit's short id by its slot, for publish to put in after the scrub. */
export function commitIds(state: ActionState | undefined): Record<string, string> {
  return state?.slot && state.base.sha ? { [state.slot]: short(state.base.sha) } : {};
}

async function deliver(text: string, ids: Record<string, string>, env: Env, options: ActionOptions): Promise<Published> {
  const published = await publish(text, { ...(env[INPUT_ENV.token] ? { token: env[INPUT_ENV.token] } : {}), env, commitIds: ids, ...(options.fetch ? { fetch: options.fetch } : {}) });
  // The comment went out: the job summary gets the same text, so the run's page shows it too.
  if (published.where === "comment" && env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, publishedText(text, ids));
  const log = options.log ?? console.log;
  log(published.where === "comment" ? `Ally AI: ${published.action} the pull request comment` : `Ally AI: wrote the job summary (${published.reason})`);
  return published;
}

/** Compares the two runs, publishes the text, and returns the check's exit code. */
export async function publishResult(options: ActionOptions = {}): Promise<ExitCode> {
  const env = options.env ?? process.env;
  const checkout = resolve(options.checkout ?? env.GITHUB_WORKSPACE ?? process.cwd());
  const log = options.log ?? console.log;
  const state = readState(env);
  const ids = commitIds(state);
  const fail = async (reason: string, notes: string[] = []) => {
    log(`Ally AI: no result: ${fillCommitIds(reason, ids)}`);
    await deliver(noResultText(reason, notes), ids, env, options);
    return EXIT.invalid;
  };
  if (!state?.runs) return fail("The tests step didn't finish, so there is nothing to compare");
  const notes = runNotes(state);
  if ("reason" in state.base) return fail(`There is no base to compare with: ${state.base.reason}`, notes);
  if (!state.runs.worktree) return fail(`There is no base to compare with: ${state.runs.base.reason ?? "its worktree wasn't added"}`, notes);

  const { reportFolder } = state.runs;
  const headRoot = join(checkout, reportFolder);
  if (!existsSync(headRoot)) return fail(`This pull request's run wrote no report: there is no ${reportFolder} folder. Check that the command runs the tests that call audit(), from the repository's root`, notes);
  const news = readReports(headRoot);
  if (!news.ok) return fail(`This pull request's report can't be read: ${inert(news.reason, 300)}`, notes);
  if (news.reports.length === 0) return fail(`This pull request's run wrote no report: ${reportFolder} holds no report.json`, notes);

  // No base report is no baseline: the base predates the tests, its setup failed, or it wrote nothing readable.
  const baseRoot = join(state.runs.worktree, reportFolder);
  const read = existsSync(baseRoot) ? readReports(baseRoot) : undefined;
  const olds: ReadReports = read?.ok ? read : { ok: true, kind: "root", reports: [] };
  const baseNotes = read && !read.ok ? [`The base's report can't be read, so it counts as no baseline: ${inert(read.reason, 300)}`] : [];
  const result = compareRuns(olds, news);
  const code = result.fails ? EXIT.confirmed : EXIT.noConfirmed;
  log(`Ally AI: compared ${displayPath(baseRoot)} with ${displayPath(headRoot)}: new ${result.new.length} (confirmed ${result.newConfirmed}), fixed ${result.fixed.length}, exit ${code}`);
  await deliver(prText(result, { reportFolder, notes: [...baseNotes, ...notes] }), ids, env, options);
  return code;
}

// ----- command line -------------------------------------------------------------------------

export async function main(args: readonly string[], options: ActionOptions = {}): Promise<number> {
  const [step] = args;
  if (step === "fetch") return fetchBase(options);
  if (step === "tests") return runTests(options);
  if (step === "publish") return publishResult(options);
  console.error("usage: tsx packages/audit/src/action.ts <fetch|tests|publish>");
  return EXIT.invalid;
}

const invokedDirectly = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) process.exitCode = await main(process.argv.slice(2));
