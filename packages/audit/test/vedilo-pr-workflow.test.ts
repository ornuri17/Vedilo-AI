// .github/workflows/vedilo-pr.yml, the action run on this repository's own sample, read as text (no
// YAML dependency): it runs on pull_request only, with read contents and write pull requests, keeps
// no credentials in .git/config, uses the action from the checkout, cancels the older run of a pull
// request, and its command runs a sample that exists and that the main test suites don't pick up.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../../..");
const yml = readFileSync(join(ROOT, ".github/workflows/vedilo-pr.yml"), "utf8");
/** The workflow without its comments, so a warning in the header can't satisfy or fail a check. */
const body = yml.replace(/^\s*#.*$/gm, "").replace(/ #.*$/gm, "");

/** The value of the action's `command` input. */
function command(): string {
  const value = body.match(/^ {10}command: (.+)$/m)?.[1];
  expect(value, "the workflow's command input").toBeDefined();
  return value!.trim();
}

describe(".github/workflows/vedilo-pr.yml", () => {
  it("runs on pull_request only, never pull_request_target, filtered to the action's paths", () => {
    expect(body).not.toContain("pull_request_target");
    expect(body).toMatch(/^on:\n {2}pull_request:\n {4}paths:\n/m);
    const paths = [...body.matchAll(/^ {6}- (.+)$/gm)].map((match) => match[1]!.trim());
    for (const path of ["packages/audit/**", "packages/reporting/**", "action.yml", "docs/examples/**"]) expect(paths).toContain(path);
    expect(body.match(/^on:\n(?: {2,}.+\n)+/m)?.[0]).not.toMatch(/push|schedule|workflow_dispatch/);
  });

  it("has read contents and write pull requests, and nothing else", () => {
    expect(body).toMatch(/^permissions:\n {2}contents: read\n {2}pull-requests: write\n(?!\s{2}\S)/m);
    expect(body.match(/permissions:/g)).toHaveLength(1);
  });

  it("checks out with no kept credentials and depth 1, then uses the action from the checkout", () => {
    expect(body).toMatch(/- uses: actions\/checkout@v6\n {8}with:\n(?: {10}.+\n)*? {10}persist-credentials: false\n/);
    expect(body).toMatch(/- uses: actions\/checkout@v6\n {8}with:\n(?: {10}.+\n)*? {10}fetch-depth: 1\n/);
    expect(body).toMatch(/^ {6}- uses: \.\/$/m);
    expect(body.indexOf("actions/checkout@v6")).toBeLessThan(body.indexOf("- uses: ./"));
  });

  it("puts each pull request in its own concurrency group and cancels the older run", () => {
    expect(body).toMatch(/^concurrency:\n {2}group: .*\$\{\{ github\.event\.pull_request\.number \}\}\n {2}cancel-in-progress: true$/m);
  });

  it("says in its header that it is not a required check", () => {
    const header = yml.slice(0, yml.indexOf("\nname:"));
    expect(header).toMatch(/Not a required check/);
    expect(header).toContain("ci.yml");
  });

  it("runs a sample that exists, and that neither main test suite picks up", () => {
    const words = command().split(/\s+/);
    expect(words.slice(0, 2)).toEqual(["npx", "tsx"]);
    const script = words[2]!;
    expect(script).toMatch(/^docs\/examples\/sample\/[\w-]+\.ts$/);
    expect(existsSync(join(ROOT, script))).toBe(true);
    // The two vitest configs include only packages/*/test and fixtures/, so the sample runs only here.
    for (const config of ["vitest.config.ts", "vitest.browser.config.ts"]) {
      const text = readFileSync(join(ROOT, config), "utf8");
      const include = text.match(/include: \[([^\]]*)\]/)?.[1] ?? "";
      expect(include, config).not.toBe("");
      for (const glob of include.match(/"[^"]+"/g) ?? []) expect(glob.startsWith('"packages/') || glob.startsWith('"fixtures/'), `${config}: ${glob}`).toBe(true);
    }
    expect(script).not.toMatch(/\.test\.ts$/);
  });

  it("serves the sample's page from fixtures/ without writing there", () => {
    const sample = readFileSync(join(ROOT, command().split(/\s+/)[2]!), "utf8");
    expect(sample).toMatch(/readFileSync\(new URL\("\.\.\/\.\.\/\.\.\/fixtures\/fx-\d+\/index\.html"/);
    expect(sample).not.toMatch(/writeFileSync|appendFileSync|copyFileSync|rmSync|renameSync/);
    expect(sample).toContain("page.route(");
  });
});
