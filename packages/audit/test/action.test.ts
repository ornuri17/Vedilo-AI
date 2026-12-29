// The parts of the pull-request action that need no browser: action.yml's steps (the tests step has
// no token, the others do), the sample workflow, the README section, the report-folder input, the
// event's base commit and the environment the team's commands get. The run itself, end to end, is
// in action.browser.test.ts. The fetch of a private repository's base runs against git's own HTTP
// backend on a local port, which refuses any request without the token.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { baseCommit, INPUT_ENV, newSlot, noResultText, publishResult, reportFolderInput, runNotes, STATE_FILE, STATE_FOLDER, teamEnv, TOKEN_VARIABLES, type ActionState } from "../src/action.ts";
import { PR_MARKER } from "../src/pr-text.ts";
import { NO_BASELINE } from "../src/cli.ts";
import { API, fakeGitHub, REPO, TOKEN } from "./github-fake.ts";
import { folder, labelFinding } from "./report-folder.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const temp = mkdtempSync(join(tmpdir(), "ally-action-unit-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

/** The steps of action.yml, each as its own block of text, by name. */
function steps(): Map<string, string> {
  const yml = readFileSync(join(ROOT, "action.yml"), "utf8");
  const body = yml.slice(yml.indexOf("  steps:\n"));
  const blocks = body.split(/\n {4}- /).slice(1);
  return new Map(blocks.map((block) => [block.match(/^name: (.+)$/m)?.[1] ?? block.split("\n")[0]!, block]));
}

describe("action.yml", () => {
  const all = steps();
  const tests = all.get("Run the tests on the base and on the pull request");

  it("installs Ally AI with npm ci in the action's folder on Node 22", () => {
    expect([...all.keys()]).toEqual(["uses: actions/setup-node@v6", "Install Ally AI", "Fetch the base commit", "Run the tests on the base and on the pull request", "Compare and publish"]);
    expect(all.get("uses: actions/setup-node@v6")).toContain("node-version: 22");
    expect(all.get("Install Ally AI")).toMatch(/working-directory: \$\{\{ github\.action_path \}\}\n\s+run: npm ci/);
  });

  it("gives the tests step no token, and the fetch and publish steps the github-token input", () => {
    expect(tests).toBeDefined();
    expect(tests).not.toMatch(/token/i);
    expect(tests).toContain(`${INPUT_ENV.command}: \${{ inputs.command }}`);
    for (const name of ["Fetch the base commit", "Compare and publish"]) expect(all.get(name)).toContain(`${INPUT_ENV.token}: \${{ inputs.github-token }}`);
    expect(all.get("Compare and publish")).toContain("if: ${{ !cancelled() }}");
  });

  it("passes the inputs through env, never into the script", () => {
    for (const block of all.values()) {
      const run = block.match(/run: (.+)$/m)?.[1] ?? "";
      expect(run).not.toContain("${{");
    }
  });

  it("declares the four inputs with their defaults", () => {
    const yml = readFileSync(join(ROOT, "action.yml"), "utf8");
    expect(yml).toMatch(/\n {2}command:\n(?: {4}.+\n)*? {4}required: true/);
    expect(yml).toMatch(/\n {2}setup:\n(?: {4}.+\n)*? {4}required: false/);
    expect(yml).toMatch(/\n {2}report-folder:\n(?: {4}.+\n)*? {4}default: ally-ai-report/);
    expect(yml).toMatch(/\n {2}github-token:\n(?: {4}.+\n)*? {4}default: \$\{\{ github\.token \}\}/);
  });
});

describe("the sample workflow and the README", () => {
  const sample = readFileSync(join(ROOT, "docs/examples/ally-pr.yml"), "utf8");
  const readme = readFileSync(join(ROOT, "packages/audit/README.md"), "utf8");
  const section = readme.slice(readme.indexOf("## On every pull request"));

  it("runs on pull_request with read contents, write pull requests and no kept credentials", () => {
    expect(sample).toMatch(/^on: pull_request$/m);
    expect(sample).toMatch(/^permissions:\n {2}contents: read\n {2}pull-requests: write$/m);
    expect(sample).toMatch(/persist-credentials: false/);
    expect(sample.replace(/^#.*$/gm, "")).not.toContain("pull_request_target");
  });

  it("is the README's workflow, with the pull_request_target warning and the v1 limit", () => {
    const workflow = sample.split("\n").filter((line) => !line.startsWith("#")).join("\n").trim();
    expect(section).toContain(`\`\`\`yaml\n${workflow}\n\`\`\``);
    expect(section).toMatch(/\*\*Warning: never run it on `pull_request_target`\.\*\*/);
    expect(section).toContain("**v1 works only in this repository.**");
    expect(section).toContain(NO_BASELINE);
  });
});

describe("inputs and state", () => {
  it("takes a report folder inside the checkout only", () => {
    expect(reportFolderInput(undefined)).toEqual({ ok: true, folder: "ally-ai-report" });
    expect(reportFolderInput(" reports/a11y/ ")).toEqual({ ok: true, folder: "reports/a11y" });
    for (const bad of ["/tmp/x", "..", "../x", "a/../../x", ".", ".git", "a/.git/x"]) expect(reportFolderInput(bad).ok, bad).toBe(false);
  });

  it("reads the base commit from a pull request event, and says why when there is none", () => {
    const write = (name: string, value: unknown) => {
      const file = join(temp, name);
      writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
      return file;
    };
    const sha = "a".repeat(40);
    expect(baseCommit({ GITHUB_EVENT_PATH: write("pr.json", { pull_request: { base: { sha } } }) })).toEqual({ sha });
    expect(baseCommit({})).toEqual({ reason: "GITHUB_EVENT_PATH isn't set" });
    expect(baseCommit({ GITHUB_EVENT_PATH: write("bad.json", "{") })).toEqual({ reason: "the event payload can't be read" });
    expect(baseCommit({ GITHUB_EVENT_PATH: write("push.json", { ref: "refs/heads/main" }) })).toEqual({ reason: "the event isn't a pull request; run the action on `pull_request`" });
    expect(baseCommit({ GITHUB_EVENT_PATH: write("odd.json", { pull_request: { base: { sha: "main; rm -rf /" } } }) })).toEqual({ reason: "the event's pull request has no base commit" });
  });

  it("gives the team's commands the job's env without any token variable", () => {
    const job = { PATH: "/usr/bin", CI: "true", HOME: "/home/runner", ...Object.fromEntries(TOKEN_VARIABLES.map((name) => [name, `secret-${name}`])), "INPUT_GITHUB-TOKEN": "x", INPUT_COMMAND: "y", github_token: "lower" };
    expect(teamEnv(job)).toEqual({ PATH: "/usr/bin", CI: "true", HOME: "/home/runner" });
  });

  it("states the team's exit codes and why a run didn't happen, and says the codes don't decide", () => {
    const sha = "b".repeat(40);
    expect(runNotes({ base: { sha }, runs: { reportFolder: "ally-ai-report", worktree: "/w", base: { setup: 1, reason: "setup exited 1, so the tests weren't run" }, head: { command: null } } })).toEqual([
      "Your tests didn't run on the base (bbbbbbb) and were stopped by a signal on this pull request. Their exit code doesn't decide this check: a new confirmed finding does.",
      "On the base: setup exited 1, so the tests weren't run.",
    ]);
  });

  it("writes a no-result text with the reason, the standing line and the marker", () => {
    const text = noResultText("This pull request's run wrote no report", ["Your tests exited 1."]);
    expect(text.split("\n").slice(0, 5)).toEqual(["### Ally AI: no result", "", "This pull request's run wrote no report.", "", "Your tests exited 1."]);
    expect(text.trimEnd().endsWith(PR_MARKER)).toBe(true);
  });
});

describe("fetching the base commit", () => {
  // A cold tsx start-up plus a fetch from the local git server can pass vitest's 5 s default when the full suite runs in parallel (#156).
  const SPAWNS_TSX_AND_GIT = 30_000;
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const AUTH = `basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`;

  /** git http-backend behind a server that answers 401 to any request without the token. */
  function privateOrigin(root: string, seen: (string | undefined)[]) {
    return createServer((request: IncomingMessage, response: ServerResponse) => {
      seen.push(request.headers.authorization);
      if (request.headers.authorization?.toLowerCase() !== AUTH.toLowerCase()) {
        response.writeHead(401, { "www-authenticate": 'Basic realm="private"' }).end();
        return;
      }
      const url = new URL(request.url ?? "/", "http://origin.test");
      const cgi = spawn("git", ["http-backend"], {
        env: {
          PATH: process.env.PATH,
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: "1",
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: request.method ?? "GET",
          CONTENT_TYPE: request.headers["content-type"] ?? "",
          GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
          HTTP_CONTENT_ENCODING: String(request.headers["content-encoding"] ?? ""),
          REMOTE_USER: "x-access-token",
        },
      });
      request.pipe(cgi.stdin);
      const chunks: Buffer[] = [];
      cgi.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      cgi.on("close", () => {
        const all = Buffer.concat(chunks);
        const end = all.indexOf("\r\n\r\n");
        const headers = all.subarray(0, end).toString().split("\r\n");
        const status = Number(headers.find((line) => line.startsWith("Status:"))?.split(" ")[1] ?? 200);
        response.writeHead(status, Object.fromEntries(headers.filter((line) => !line.startsWith("Status:")).map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()])));
        response.end(all.subarray(end + 4));
      });
    });
  }

  it("fetches a private repository's base with the token, and keeps the token out of .git/config", async () => {
    const root = join(temp, "served");
    const team = join(root, "team");
    git(temp, "init", "-q", team);
    git(team, "config", "uploadpack.allowAnySHA1InWant", "true");
    const commit = (message: string) => {
      writeFileSync(join(team, "file.txt"), message);
      git(team, "add", "-A");
      git(team, "-c", "user.name=Team", "-c", "user.email=team@example.test", "commit", "-qm", message);
      return git(team, "rev-parse", "HEAD");
    };
    const base = commit("base");
    commit("head");
    const checkout = join(temp, "private-checkout");
    git(temp, "clone", "-q", "--depth=1", `file://${team}`, checkout);
    expect(() => git(checkout, "cat-file", "-e", `${base}^{commit}`)).toThrow();

    const seen: (string | undefined)[] = [];
    const server = privateOrigin(root, seen);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      git(checkout, "remote", "set-url", "origin", `${serverUrl}/team`);
      const event = join(temp, "private-event.json");
      writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { sha: base } } }));
      const empty = join(temp, "empty.gitconfig");
      writeFileSync(empty, "");
      const env = { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_GLOBAL: empty, GIT_CONFIG_NOSYSTEM: "1", GITHUB_EVENT_PATH: event, GITHUB_SERVER_URL: serverUrl, RUNNER_TEMP: join(temp, "private-runner"), [INPUT_ENV.token]: TOKEN };
      // The fetch runs git, which waits on the server: the sync spawn would block this test's own server.
      const code = await new Promise<number>((done) => {
        const child = spawn(process.execPath, ["--import", "tsx", "-e", `import { fetchBase } from ${JSON.stringify(join(ROOT, "packages/audit/src/action.ts"))}; process.exitCode = fetchBase({ checkout: ${JSON.stringify(checkout)}, stdio: "ignore", log: () => {} });`], { cwd: ROOT, env, stdio: "ignore" });
        child.on("close", (status) => done(status ?? -1));
      });
      expect(code).toBe(0);
      expect(git(checkout, "cat-file", "-t", base)).toBe("commit");
      const state = JSON.parse(readFileSync(join(temp, "private-runner", "ally-ai-action", "state.json"), "utf8"));
      expect(state).toEqual({ slot: expect.stringMatching(/^⟦commit [a-z]{12}⟧$/), base: { sha: base } });
      // First as the remote allows (refused), then with the token.
      expect(seen[0]).toBeUndefined();
      expect(seen).toContain(AUTH);
      expect(readFileSync(join(checkout, ".git", "config"), "utf8")).not.toContain(Buffer.from(`x-access-token:${TOKEN}`).toString("base64"));
      expect(JSON.stringify(state)).not.toContain(TOKEN);
    } finally {
      await new Promise((done) => server.close(done));
    }
  }, SPAWNS_TSX_AND_GIT);
});

describe("the base commit in the comment", () => {
  // 1 short id in about 27 is all digits, which the scrub masks as a one-time code ("[code]").
  const SHA = `5986241${"a".repeat(33)}`;
  let cases = 0;

  /** The publish step on a state the earlier steps could have written, with a comment and a summary to read. */
  async function publishOn(state: (dir: string) => ActionState) {
    const dir = join(temp, `digits-${++cases}`);
    const checkout = join(dir, "checkout");
    mkdirSync(join(dir, "runner", STATE_FOLDER), { recursive: true });
    mkdirSync(checkout, { recursive: true });
    const written = state(dir);
    writeFileSync(join(dir, "runner", STATE_FOLDER, STATE_FILE), JSON.stringify(written));
    const event = join(dir, "event.json");
    writeFileSync(event, JSON.stringify({ pull_request: { number: 7, base: { sha: SHA, repo: { full_name: REPO } }, head: { repo: { full_name: REPO } } } }));
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const github = fakeGitHub();
    const env = { GITHUB_EVENT_PATH: event, GITHUB_STEP_SUMMARY: summary, GITHUB_API_URL: API, RUNNER_TEMP: join(dir, "runner"), [INPUT_ENV.token]: TOKEN };
    const code = await publishResult({ env, checkout, fetch: github.fetch, log: () => {} });
    expect(github.comments).toHaveLength(1);
    return { code, dir, checkout, texts: [github.comments[0]!.body, readFileSync(summary, "utf8")], slot: written.slot! };
  }

  const expectId = (texts: string[], slot: string, ...phrases: string[]) => {
    for (const text of texts) {
      for (const phrase of phrases) expect(text).toContain(phrase);
      expect(text).not.toContain("[code]");
      expect(text).not.toContain(slot);
      expect(text).not.toContain("⟦");
    }
  };

  it("keeps an all-digit short id in a comparison's comment and summary", async () => {
    const slot = newSlot();
    const run = await publishOn((dir) => {
      folder(join(dir, "checkout", "ally-ai-report"), "sign-up", [labelFinding("main/form/textbox[email]")]);
      mkdirSync(join(dir, "worktree"));
      return { slot, base: { sha: SHA }, runs: { reportFolder: "ally-ai-report", worktree: join(dir, "worktree"), base: { command: 0 }, head: { command: 1 } } };
    });
    expect(run.code).toBe(0);
    expectId(run.texts, slot, "Your tests exited 0 on the base (5986241) and exited 1 on this pull request.");
  });

  it("keeps it in the reason when the base couldn't be fetched", async () => {
    const slot = newSlot();
    const run = await publishOn(() => ({ slot, base: { sha: SHA, reason: `the base commit ${slot} couldn't be fetched from origin` }, runs: { reportFolder: "ally-ai-report", base: { reason: `the base commit ${slot} couldn't be fetched from origin` }, head: { command: 0 } } }));
    expect(run.code).toBe(2);
    expectId(run.texts, slot, "There is no base to compare with: the base commit 5986241 couldn't be fetched from origin.", "on the base (5986241)");
  });

  it("keeps it in the reason when the base's worktree couldn't be added", async () => {
    const slot = newSlot();
    const run = await publishOn(() => ({ slot, base: { sha: SHA }, runs: { reportFolder: "ally-ai-report", base: { reason: `a worktree for the base commit ${slot} couldn't be added` }, head: { command: 0 } } }));
    expect(run.code).toBe(2);
    expectId(run.texts, slot, "There is no base to compare with: a worktree for the base commit 5986241 couldn't be added.", "On the base: a worktree for the base commit 5986241 couldn't be added.");
  });

  it("makes a slot of letters that the scrub leaves as it is", () => {
    const slots = new Set(Array.from({ length: 50 }, newSlot));
    expect(slots.size).toBe(50);
    for (const slot of slots) expect(slot).toMatch(/^⟦commit [a-z]{12}⟧$/);
  });
});
