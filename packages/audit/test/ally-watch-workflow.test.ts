// docs/examples/ally-watch.yml, the sample nightly workflow, read as text (no YAML dependency): it
// runs on a schedule and by hand only, reads contents and nothing more, restores and saves the
// history in the Actions cache, adds tonight's run under a name the scrubber leaves alone and that
// sorts in time order, keeps only the last N runs (its shell runs here on a temp folder), runs
// `ally-ai watch` as USAGE spells it, tees the output to a file and the job summary, and uploads
// tonight's run. It is a sample only: nothing of it is under .github/workflows/.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compareNames } from "@ally-ai/reporting";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LAST, USAGE } from "../src/cli.ts";
import { scrubDocument } from "../src/scrub.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const yml = readFileSync(join(ROOT, "docs/examples/ally-watch.yml"), "utf8");
/** The workflow without its comments, so a note in a comment can't satisfy or fail a check. */
const body = yml.replace(/^\s*#.*$/gm, "").replace(/ #.*$/gm, "");

/** The job's steps, in order, each dedented so its keys start the line (a step starts with `      - `). */
const steps = body
  .slice(body.indexOf("    steps:\n"))
  .split(/^ {6}- /m)
  .slice(1)
  .map((text) => text.replace(/^ {8}/gm, ""));

/** The one step that `test` matches, by its name or its `uses`. */
function step(test: RegExp): string {
  const found = steps.filter((text) => test.test(text));
  expect(found, `one step matching ${test}`).toHaveLength(1);
  return found[0]!;
}
const position = (text: string) => steps.indexOf(text);

/** A step's `run: |` script, without the block's indentation. */
function script(text: string): string {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^run: \|$/.test(line));
  expect(start, "a `run: |` block").toBeGreaterThan(-1);
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line !== "" && !line.startsWith("  ")) break;
    block.push(line.slice(2));
  }
  return block.join("\n").trim();
}

/** The value of a top-level `env:` entry. */
function env(name: string): string {
  const value = body.match(/^env:\n((?: {2}.+\n)+)/m)?.[1]?.match(new RegExp(`^ {2}${name}: (.+)$`, "m"))?.[1];
  expect(value, `env ${name}`).toBeDefined();
  return value!.trim();
}

const restore = step(/uses: actions\/cache\/restore@/);
const tests = step(/name: Run the tests that call audit\(\)/);
const add = step(/name: Add tonight's run/);
const prune = step(/name: Keep only the last runs/);
const save = step(/uses: actions\/cache\/save@/);
const watch = step(/name: Ally AI watch/);
const upload = step(/uses: actions\/upload-artifact@/);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ally-watch-workflow-"));
  temps.push(dir);
  return dir;
}

describe("docs/examples/ally-watch.yml", () => {
  it("runs on a schedule and by hand, on nothing else", () => {
    const on = body.match(/^on:\n((?: {2,}.+\n)+)/m)?.[1];
    expect(on, "the on: block").toBeDefined();
    expect(on!.match(/^ {2}\S[^:]*:/gm)).toEqual(["  schedule:", "  workflow_dispatch:"]);
    expect(on).toMatch(/^ {4}- cron: "[\d*/,-]+( [\d*/,-]+){4}"$/m);
  });

  it("reads contents and nothing more, with no job-level permissions", () => {
    expect(body).toMatch(/^permissions:\n {2}contents: read\n(?! {2}\S)/m);
    expect(body.match(/permissions:/g)).toHaveLength(1);
  });

  it("runs one night at a time, so two runs never save the history over each other", () => {
    expect(body).toMatch(/^concurrency:\n {2}group: \S+\n {2}cancel-in-progress: false$/m);
  });

  it("checks out with no kept credentials, and the tests' exit code doesn't stop the job", () => {
    expect(body).toMatch(/- uses: actions\/checkout@v6\n {8}with:\n(?: {10}.+\n)*? {10}persist-credentials: false\n/);
    expect(tests).toMatch(/^continue-on-error: true$/m);
  });

  it("restores the history before the tests and saves it after pruning, under the run's key", () => {
    const runs = "${{ env.RUNS_FOLDER }}";
    expect(restore).toMatch(/uses: actions\/cache\/restore@v4\n/);
    expect(restore).toContain(`\n  path: ${runs}\n`);
    expect(restore).toContain("\n  key: ally-ai-runs-${{ github.run_id }}\n");
    expect(restore).toMatch(/\n {2}restore-keys: ally-ai-runs-\n/);
    expect(save).toMatch(/uses: actions\/cache\/save@v4\n/);
    expect(save).toContain(`\n  path: ${runs}\n`);
    expect(save).toContain("\n  key: ally-ai-runs-${{ github.run_id }}\n");
    // Saved even when a later or earlier step fails, so one bad night doesn't drop the history.
    expect(save).toMatch(/^if: always\(\)$/m);
    expect(position(restore)).toBeLessThan(position(tests));
    expect(position(tests)).toBeLessThan(position(add));
    expect(position(add)).toBeLessThan(position(prune));
    expect(position(prune)).toBeLessThan(position(save));
    expect(position(save)).toBeLessThan(position(watch));
  });

  it("adds tonight's report folder as one run, and stops when the tests wrote none", () => {
    expect(env("REPORT_FOLDER")).toBe("ally-ai-report");
    expect(add).toMatch(/^id: tonight$/m);
    const text = script(add);
    expect(text).toContain('cp -R "$REPORT_FOLDER" "$RUNS_FOLDER/$name"');
    expect(text).toContain('echo "name=$name" >> "$GITHUB_OUTPUT"');

    const dir = tempDir();
    const output = join(dir, "output");
    const run = (cwd: string) =>
      execFileSync("bash", ["-eo", "pipefail", "-c", text], { cwd, env: { PATH: process.env.PATH, REPORT_FOLDER: "ally-ai-report", RUNS_FOLDER: "ally-ai-runs", GITHUB_OUTPUT: output }, stdio: "pipe" });
    expect(() => run(dir)).toThrow();
    expect(existsSync(join(dir, "ally-ai-runs"))).toBe(false);

    mkdirSync(join(dir, "ally-ai-report", "sign-up"), { recursive: true });
    run(dir);
    const [name] = readdirSync(join(dir, "ally-ai-runs"));
    expect(existsSync(join(dir, "ally-ai-runs", name!, "sign-up"))).toBe(true);
    expect(readFileSync(output, "utf8")).toBe(`name=${name}\n`);
  });

  it("names a run so that it sorts in time order and the scrubber leaves it as it is", () => {
    const format = script(add).match(/name="\$\(date -u \+([^)"\s]+)\)"/)?.[1];
    expect(format, "the date format of the run's name").toBeDefined();
    // Times that would look like a one-time code (six digits) or sort wrong if written without separators.
    const times = ["2026-01-02T03:04:05Z", "2026-01-02T11:45:44Z", "2026-10-20T23:59:59Z", "2027-01-01T00:00:00Z"];
    const names = times.map((time) => execFileSync("date", ["-u", "-d", time, `+${format}`], { encoding: "utf8" }).trim());
    for (const name of names) {
      expect(scrubDocument(name)).toBe(name);
      expect(name).toMatch(/^[\w-]+$/); // a folder name, and an artifact name
    }
    expect([...names].reverse().sort(compareNames)).toEqual(names);
    expect([...names].reverse().sort()).toEqual(names); // the prune step's C-locale sort agrees
  });

  it("keeps only the last LAST runs, the same number watch reads", () => {
    const last = env("LAST");
    expect(last).toMatch(/^[1-9]\d*$/);
    expect(Number(last)).toBe(DEFAULT_LAST);
    const text = script(prune);
    const run = (cwd: string, keep: number) =>
      execFileSync("bash", ["-eo", "pipefail", "-c", text], { cwd, env: { PATH: process.env.PATH, RUNS_FOLDER: "ally-ai-runs", LAST: String(keep) }, stdio: "pipe" });

    const dir = tempDir();
    const names = Array.from({ length: 10 }, (_, index) => `2026-12-${String(index + 1).padStart(2, "0")}T03-17-00Z`);
    for (const name of [...names].reverse()) mkdirSync(join(dir, "ally-ai-runs", name, "sign-up"), { recursive: true });
    run(dir, 7);
    expect(readdirSync(join(dir, "ally-ai-runs")).sort()).toEqual(names.slice(-7));
    run(dir, 20); // fewer runs than LAST: nothing goes
    expect(readdirSync(join(dir, "ally-ai-runs"))).toHaveLength(7);
    run(dir, 1);
    expect(readdirSync(join(dir, "ally-ai-runs"))).toEqual([names.at(-1)]);
  });

  it("runs ally-ai watch as USAGE spells it, on the runs folder with --last LAST", () => {
    const usage = USAGE.split("\n").find((line) => line.includes(" watch "))!;
    const spelled = usage.replace(/^usage:/, "").trim().split(/\s+\(/)[0]!.split(/\s+/);
    expect(spelled).toEqual(["npm", "run", "ally-ai", "--", "watch", "<runs-folder>", "[--last", "<n>]"]);

    const line = watch.match(/^run: (.+)$/m)?.[1];
    expect(line, "the watch step's run line").toBeDefined();
    const [command, ...pipe] = line!.split(" | ");
    // --silent is npm's own flag: it keeps npm's "> ally-ai ..." header out of the Markdown.
    const words = command!.trim().split(/\s+/);
    expect(words.slice(0, 3)).toEqual(["npm", "run", "--silent"]);
    const scriptWords = [...words.slice(0, 2), ...words.slice(3)];
    expect(scriptWords.slice(0, 5)).toEqual(spelled.slice(0, 5));
    expect(scriptWords.slice(5)).toEqual(['"$RUNS_FOLDER"', "--last", '"$LAST"']);
    expect(spelled.slice(6)).toEqual(["[--last", "<n>]"]);
    expect(env("RUNS_FOLDER")).toBe("ally-ai-runs");

    // A pipe hides watch's exit code unless the shell has pipefail, which `shell: bash` turns on.
    expect(watch).toMatch(/^shell: bash$/m);
    expect(pipe).toEqual(['tee -a "$GITHUB_STEP_SUMMARY" ally-ai-watch.md']);
    expect(watch).not.toMatch(/^(if|continue-on-error):/m);
  });

  it("uploads tonight's run and the watch text, whenever tonight's run was added", () => {
    expect(upload).toMatch(/uses: actions\/upload-artifact@v4\n/);
    expect(upload).toMatch(/^if: always\(\) && steps\.tonight\.outcome == 'success'$/m);
    expect(upload).toContain("\n  name: ally-ai-run-${{ steps.tonight.outputs.name }}\n");
    expect(upload).toMatch(/\n {2}path: \|\n {4}\$\{\{ env\.RUNS_FOLDER \}\}\/\$\{\{ steps\.tonight\.outputs\.name \}\}\n {4}ally-ai-watch\.md\n/);
    expect(position(watch)).toBeLessThan(position(upload));
  });

  it("is a sample only: nothing of it is under .github/workflows/", () => {
    const dir = join(ROOT, ".github/workflows");
    const names = existsSync(dir) ? readdirSync(dir) : [];
    expect(names.filter((name) => name.startsWith("ally-watch"))).toEqual([]);
    expect(yml.split("\n")[0]).toMatch(/^# A sample, not a workflow of this repository/);
  });

  it("is described in the README's Nightly watch section", () => {
    const readme = readFileSync(join(ROOT, "packages/audit/README.md"), "utf8");
    const section = readme.match(/^## Nightly watch\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1];
    expect(section, "a Nightly watch section").toBeDefined();
    expect(section).toContain("docs/examples/ally-watch.yml");
    expect(section).toContain("No baseline yet");
    expect(section).toMatch(/flaky/i);
    expect(section).toContain("<runs-folder>");
  });
});
