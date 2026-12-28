// `ally-ai compare` on report folders audit(page) really wrote: a benchmark fixture page, served
// from fixtures/ and never edited, and a changed copy of it in a temp folder with one label taken
// away. The copy's run has new confirmed findings for that field (exit 1); the other way round they
// are fixed (exit 0); and a blocked run of the same test never shows them as fixed.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { audit } from "../src/index.ts";
import { compare, EXIT, type Output } from "../src/cli.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const FIXTURE = "fx-01";
const PAGE = join(REPO, "fixtures", FIXTURE, "index.html");
const LABEL = '<label for="email">Work email</label>';
const TEST = "sign-up-form";

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const pageHash = sha(PAGE);

let browser: Browser;
let original: FixtureServer;
let changed: FixtureServer;
let temp: string;

/** Audits one page as a team's test named TEST does, into `<root>/<TEST>`. */
async function run(root: string, open: (page: import("playwright").Page) => Promise<void>): Promise<string> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await open(page);
  await audit(page, { name: TEST, dir: root });
  await context.close();
  return root;
}

let before: string;
let after: string;
let blocked: string;

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), "ally-compare-"));
  const copy = join(temp, "pages", FIXTURE);
  mkdirSync(copy, { recursive: true });
  const html = readFileSync(PAGE, "utf8");
  expect(html).toContain(LABEL);
  writeFileSync(join(copy, "index.html"), html.replace(LABEL, ""));

  browser = await chromium.launch();
  original = await startFixtureServer(join(REPO, "fixtures"));
  changed = await startFixtureServer(join(temp, "pages"));
  before = await run(join(temp, "before"), (page) => page.goto(original.pageUrl(FIXTURE)).then(() => undefined));
  after = await run(join(temp, "after"), (page) => page.goto(changed.pageUrl(FIXTURE)).then(() => undefined));
  // The same test, blocked: the page is closed before the audit, a test failure.
  blocked = join(temp, "blocked");
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(changed.pageUrl(FIXTURE));
  await page.close();
  await audit(page, { name: TEST, dir: blocked });
  await context.close();
});
afterAll(async () => {
  await browser?.close();
  await original?.close();
  await changed?.close();
  rmSync(temp, { recursive: true, force: true });
});

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

/** The lines of the two rules the unlabeled email field fails: its label and its accessible name. */
const fieldLines = (lines: string[]) => lines.filter((line) => /rule\.(forms\.label-present|controls\.accessible-name) v\d+, WCAG .*, textbox at main\/form\/textbox/.test(line));

it("lists the copy's unlabeled field as new confirmed findings and exits 1", () => {
  const output = captured();
  expect(compare(before, after, output)).toBe(EXIT.confirmed);
  expect(output.stderr).toEqual([]);
  expect(output.stdout[0]).toMatch(/: new 2 \(confirmed 2\), fixed 0, unchanged 0, not checked 0, no longer run 0$/);
  const lines = fieldLines(output.stdout.slice(output.stdout.indexOf("New:")));
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line).toMatch(new RegExp(`^- confirmed .*\\(${TEST}, audit-1\\)$`));
});

it("lists them as fixed the other way round and exits 0", () => {
  const output = captured();
  expect(compare(after, before, output)).toBe(EXIT.noConfirmed);
  expect(output.stdout[0]).toMatch(/: new 0 \(confirmed 0\), fixed 2, unchanged 0, not checked 0, no longer run 0$/);
  expect(fieldLines(output.stdout.slice(output.stdout.indexOf("Fixed:")))).toHaveLength(2);
});

it("never shows them as fixed when the new run was blocked", () => {
  const output = captured();
  expect(compare(after, blocked, output)).toBe(EXIT.noConfirmed);
  expect(output.stdout).not.toContain("Fixed:");
  expect(output.stdout[0]).toMatch(/: new 0 \(confirmed 0\), fixed 0, unchanged 0, not checked 2, no longer run 0$/);
  expect(output.stdout).toContain("Not checked, so not counted as fixed:");
  const lines = fieldLines(output.stdout);
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line).toMatch(/: audit-1 hit a test failure/);
});

it("gives the same result through `npm run ally-ai -- compare`, and leaves fixtures/ unchanged", async () => {
  const { code, stdout } = await new Promise<{ code: number; stdout: string }>((done) => {
    execFile("npm", ["run", "--silent", "ally-ai", "--", "compare", before, after], { cwd: REPO }, (error, out) => done({ code: error ? Number((error as { code?: number }).code) : 0, stdout: out }));
  });
  expect(code).toBe(EXIT.confirmed);
  expect(stdout).toContain("new 2 (confirmed 2)");
  expect(sha(PAGE)).toBe(pageHash);
});
