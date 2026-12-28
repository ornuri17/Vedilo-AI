// The pull-request action end to end (action.ts, the three steps action.yml runs): a temp git
// repository with an `origin`, whose commits each hold a small team test that audits a page with
// audit(). The page is the benchmark fixture fx-01, copied as it is or changed in the copy; fixtures/
// itself is never edited. Each case clones the pull request's head with depth 1, as checkout does,
// so the fetch step has to bring the base commit, and then runs fetch, tests and publish against an
// in-memory GitHub. The origin is the team's own repository, cloned from as GitHub would be.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { fetchBase, INPUT_ENV, NO_REPORT_HEADING, publishResult, runTests, STATE_FOLDER } from "../src/action.ts";
import { COMMENT_AUTHOR } from "../src/github.ts";
import { NO_BASELINE } from "../src/cli.ts";
import { folderName } from "../src/write.ts";
import { PR_MARKER } from "../src/pr-text.ts";
import { API, fakeGitHub, REPO, TOKEN } from "./github-fake.ts";
import { CODE, EMAIL, LONG_TOKEN, PASSWORD, SECRETS, TYPED_CODE, TYPED_EMAIL, URL_TOKEN } from "./secrets.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const FIXTURE = join(ROOT, "fixtures", "fx-01", "index.html");
const TSX = join(ROOT, "node_modules", ".bin", "tsx");
const EMAIL_LABEL = '<label for="email">Work email</label>';
const NAME_LABEL = '<label for="full-name">Full name</label>';
const EMAIL_FIELD = `<div class="field">
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" autocomplete="email" required>`;
// The label still names the field, but is read after it while it is shown above it: only a suspected finding.
const EMAIL_FIELD_REVERSED = `<div class="field" style="display:flex;flex-direction:column-reverse">
      <input id="email" name="email" type="email" autocomplete="email" required>
      <label for="email">Work email</label>`;
// Page text that reaches a finding's element name: what a report written before the scrub would hold.
const PAGE_SECRETS = `We sent a code to ${EMAIL}. Your code is ${CODE}. password: ${PASSWORD} /next?token=${URL_TOKEN} session ${LONG_TOKEN} ${TYPED_EMAIL} code: ${TYPED_CODE}`;
// Tokens the job could hold; none may reach the team's commands. Split so no token-shaped literal sits in the file.
const PLANTED = { GITHUB_TOKEN: TOKEN, GH_TOKEN: `${TOKEN}-gh`, "INPUT_GITHUB-TOKEN": `${TOKEN}-input`, ACTIONS_RUNTIME_TOKEN: `${TOKEN}-runtime`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: `${TOKEN}-oidc` };

const FOLDER = folderName({ name: "sign-up form" });
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const fixtureHash = sha256(FIXTURE);
const fixture = readFileSync(FIXTURE, "utf8");

let temp: string;
let origin: string;
const commits: Record<string, string> = {};

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The team's test: audits page.html as https://shop.test<path>, then asserts no confirmed failure, as a team's test would. */
function teamTest(path: string, tamper: boolean): string {
  return `import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from ${JSON.stringify(join(ROOT, "node_modules", "playwright", "index.mjs"))};
import { audit } from ${JSON.stringify(join(ROOT, "packages", "audit", "src", "index.ts"))};

appendFileSync(process.env.ALLY_TEST_ENV_FILE, JSON.stringify(process.env) + "\\n");
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await context.newPage();
const body = readFileSync("page.html", "utf8");
await page.route("https://shop.test/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body }));
await page.goto(${JSON.stringify(`https://shop.test${path}`)});
const result = await audit(page, { name: "sign-up form" });
await browser.close();
${
  tamper
    ? `// A report as an older writer could have left it: page text unscrubbed in a finding's name.
const root = "ally-ai-report";
for (const folder of readdirSync(root)) {
  const file = join(root, folder, "report.json");
  const report = JSON.parse(readFileSync(file, "utf8"));
  for (const finding of report.findings) if (finding.element) finding.element.name = ${JSON.stringify(PAGE_SECRETS)};
  writeFileSync(file, JSON.stringify(report));
}`
    : ""
}
result.assertNoConfirmed();
`;
}

/** Commits one state of the team's repository on its own branch. */
function commit( branch: string, files: { page?: string; path?: string; tamper?: boolean; test?: boolean }) {
  git(origin, "checkout", "-q", "--orphan", branch);
  git(origin, "rm", "-rfq", "--ignore-unmatch", ".");
  if (files.test !== false) {
    writeFileSync(join(origin, "page.html"), files.page ?? fixture);
    writeFileSync(join(origin, "audit-page.mts"), teamTest(files.path ?? "/sign-up", files.tamper ?? false));
  } else {
    writeFileSync(join(origin, "README.md"), "Before the accessibility tests.\n");
  }
  git(origin, "add", "-A");
  git(origin, "-c", "user.name=Team", "-c", "user.email=team@example.test", "commit", "-qm", branch);
  commits[branch] = git(origin, "rev-parse", "HEAD");
}

beforeAll(() => {
  temp = mkdtempSync(join(tmpdir(), "ally-action-"));
  origin = join(temp, "team");
  git(temp, "init", "-q", origin);
  // GitHub serves any commit by id; so does this origin.
  git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  expect(fixture).toContain(EMAIL_LABEL);
  expect(fixture).toContain(NAME_LABEL);
  expect(fixture).toContain(EMAIL_FIELD);
  const unlabeled = fixture.replace(EMAIL_LABEL, "");
  commit("original", {});
  commit("unlabeled", { page: unlabeled });
  commit("unlabeled-2", { page: unlabeled.replace(NAME_LABEL, "") });
  commit("reversed", { page: fixture.replace(EMAIL_FIELD, EMAIL_FIELD_REVERSED) });
  commit("secrets", { page: unlabeled, path: `/verify?token=${URL_TOKEN}&session=${LONG_TOKEN}`, tamper: true });
  commit("before-tests", { test: false });
});
afterAll(() => {
  if (temp) rmSync(temp, { recursive: true, force: true });
});

let runs = 0;

/** One run of the action's three steps on pull request 7, base and head named by branch. */
async function action(github: ReturnType<typeof fakeGitHub>, base: string, head: string, inputs: { setup?: string } = {}) {
  const n = ++runs;
  const checkout = join(temp, `checkout-${n}`);
  git(temp, "clone", "-q", "--depth=1", "--branch", head, `file://${origin}`, checkout);
  expect(() => git(checkout, "cat-file", "-e", `${commits[base]}^{commit}`)).toThrow();
  const event = join(temp, `event-${n}.json`);
  const summary = join(temp, `summary-${n}.md`);
  const envFile = join(temp, `env-${n}.jsonl`);
  writeFileSync(event, JSON.stringify({ action: "synchronize", number: 7, pull_request: { number: 7, base: { sha: commits[base], repo: { full_name: REPO } }, head: { sha: commits[head], repo: { full_name: REPO } } } }));
  writeFileSync(summary, "");
  writeFileSync(envFile, "");
  const job = { ...process.env, GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary, GITHUB_API_URL: API, GITHUB_WORKSPACE: checkout, RUNNER_TEMP: join(temp, `runner-${n}`), ALLY_TEST_ENV_FILE: envFile };
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const common = { checkout, stdio: "ignore" as const, log };

  expect(fetchBase({ ...common, env: { ...job, [INPUT_ENV.token]: TOKEN } })).toBe(0);
  const testsEnv = { ...job, ...PLANTED, [INPUT_ENV.command]: `"${TSX}" audit-page.mts`, ...(inputs.setup ? { [INPUT_ENV.setup]: inputs.setup } : {}) };
  expect(runTests({ ...common, env: testsEnv })).toBe(0);
  const code = await publishResult({ ...common, env: { ...job, [INPUT_ENV.token]: TOKEN }, fetch: github.fetch });
  const envs = readFileSync(envFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, string>);
  return { code, checkout, logs, envs, worktree: join(temp, `runner-${n}`, STATE_FOLDER, "base"), summary: () => readFileSync(summary, "utf8") };
}

const only = (github: ReturnType<typeof fakeGitHub>) => {
  expect(github.comments).toHaveLength(1);
  expect(github.comments[0]!.login).toBe(COMMENT_AUTHOR);
  return github.comments[0]!.body;
};
const confirmedLines = (body: string) => body.split("\n").filter((line) => line.startsWith("- **confirmed**"));

it("fails on a new confirmed finding and comments it once; the next push updates the same comment", async () => {
  const github = fakeGitHub();
  const first = await action(github, "original", "unlabeled", { setup: "echo ready > setup-ran.txt" });
  expect(first.code).toBe(1);
  const body = only(github);
  expect(body.split("\n")[0]).toBe("### Ally AI: 2 new confirmed findings");
  const lines = confirmedLines(body);
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line).toMatch(new RegExp(`\`rule\\.(forms\\.label-present|controls\\.accessible-name)\` v\\d+, .*textbox.*; evidence \`ally-ai-report/${FOLDER}/evidence/`));
  // The team's tests failed on both sides (assertNoConfirmed on the base's own findings too), and that is shown, not decisive.
  expect(body).toMatch(new RegExp(`Your tests exited 0 on the base \\(${commits.original!.slice(0, 7)}\\) and exited 1 on this pull request\\. Their exit code doesn't decide this check`));
  expect(body.trimEnd().endsWith(PR_MARKER)).toBe(true);
  // The comment went out, and the job summary holds the same text.
  expect(first.summary()).toBe(body);
  // Setup ran in both checkouts, and the base ran in a worktree outside the pull request's checkout.
  expect(readFileSync(join(first.worktree, "setup-ran.txt"), "utf8")).toBe("ready\n");
  expect(readFileSync(join(first.checkout, "setup-ran.txt"), "utf8")).toBe("ready\n");
  expect(first.worktree.startsWith(`${first.checkout}/`)).toBe(false);
  expect(git(first.worktree, "rev-parse", "HEAD")).toBe(commits.original);

  const second = await action(github, "original", "unlabeled-2");
  expect(second.code).toBe(1);
  const updated = only(github);
  expect(updated).not.toBe(body);
  expect(updated.split("\n")[0]).toBe("### Ally AI: 4 new confirmed findings");
  expect(github.sent.map(({ method }) => method)).toEqual(["GET", "POST", "GET", "PATCH"]);
  expect(second.logs).toContain("Ally AI: updated the pull request comment");
}, 180_000);

it("passes with only suspected findings, shown collapsed", async () => {
  const github = fakeGitHub();
  const run = await action(github, "original", "reversed");
  expect(run.code).toBe(0);
  const body = only(github);
  expect(body.split("\n")[0]).toBe("### Ally AI: no new confirmed finding");
  expect(confirmedLines(body)).toEqual([]);
  const open = body.indexOf("<details><summary>New suspected and inconclusive (1)</summary>");
  const close = body.indexOf("</details>");
  expect(open).toBeGreaterThan(0);
  const inside = body.slice(open, close);
  expect(inside).toMatch(/- \*\*suspected\*\* `rule\.reading\.meaningful-sequence` v\d+/);
  expect(body.slice(0, open)).not.toContain("**suspected**");
}, 180_000);

it("lists a fixed finding under fixed", async () => {
  const github = fakeGitHub();
  const run = await action(github, "unlabeled", "original");
  expect(run.code).toBe(0);
  const body = only(github);
  expect(body).toContain("**Fixed (2)**");
  const fixed = body.slice(body.indexOf("**Fixed (2)**")).split("\n").filter((line) => line.startsWith("- **confirmed**"));
  expect(fixed).toHaveLength(2);
  for (const line of fixed) expect(line).toMatch(/`rule\.(forms\.label-present|controls\.accessible-name)`/);
  expect(confirmedLines(body.slice(0, body.indexOf("**Fixed (2)**")))).toEqual([]);
  // The base's tests failed and this pull request's passed.
  expect(body).toContain("Your tests exited 1 on the base");
  expect(body).toContain("and exited 0 on this pull request");
}, 180_000);

it("passes with no baseline when the base has no tests yet, and shows every finding as new", async () => {
  const github = fakeGitHub();
  const run = await action(github, "before-tests", "unlabeled");
  expect(run.code).toBe(0);
  const body = only(github);
  expect(body.split("\n")[0]).toBe(`### Ally AI: 2 new confirmed findings. ${NO_BASELINE}`);
  expect(confirmedLines(body)).toHaveLength(2);
  expect(existsSync(join(run.worktree, "ally-ai-report"))).toBe(false);
}, 180_000);

it("puts scrubbed text only in the comment and the job summary, and gives the tests no token", async () => {
  const github = fakeGitHub();
  const run = await action(github, "original", "secrets");
  expect(run.code).toBe(1);
  const body = only(github);
  const sent = github.sent.filter((request) => request.body !== undefined).map((request) => JSON.parse(request.body!).body as string);
  // The secrets did reach the report, so the sink's scrub is what kept them out.
  const report = readFileSync(join(run.checkout, "ally-ai-report", FOLDER, "report.json"), "utf8");
  expect(report).toContain(EMAIL);
  for (const text of [body, run.summary(), ...sent]) {
    const plain = text.replace(/＠/g, "@").replace(/＜/g, "<");
    for (const secret of SECRETS) expect(plain.includes(secret), secret).toBe(false);
    expect(plain).not.toContain(LONG_TOKEN.slice(0, 12));
    expect(plain).toContain("We sent a code to [email]. Your code is [code].");
  }

  // Both runs of the team's test saw the job's env, with every token taken out.
  expect(run.envs).toHaveLength(2);
  for (const env of run.envs) {
    expect(env.ALLY_TEST_ENV_FILE).toBeDefined();
    for (const name of [...Object.keys(PLANTED), INPUT_ENV.token]) expect(env[name], name).toBeUndefined();
    const all = JSON.stringify(env);
    for (const value of Object.values(PLANTED)) expect(all).not.toContain(value);
  }
  // The token never reached the checkout's git config either.
  expect(readFileSync(join(run.checkout, ".git", "config"), "utf8")).not.toContain(TOKEN);
}, 180_000);

it("exits 2 with the reason when the pull request's run writes no report, and still comments", async () => {
  const github = fakeGitHub();
  const run = await action(github, "original", "before-tests");
  expect(run.code).toBe(2);
  const body = only(github);
  expect(body.split("\n")[0]).toBe(NO_REPORT_HEADING);
  expect(body).toContain("This pull request's run wrote no report: there is no ally-ai-report folder.");
  expect(body).toContain("exited 1 on this pull request");
  expect(body.trimEnd().endsWith(PR_MARKER)).toBe(true);
}, 180_000);

it("leaves fixtures/ unchanged", () => {
  expect(sha256(FIXTURE)).toBe(fixtureHash);
});
