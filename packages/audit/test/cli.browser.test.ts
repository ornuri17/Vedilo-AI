// `npm run ally-ai -- check <folder>` on report folders audit(page) really wrote: exit 0 with no
// confirmed failure, 1 with one, and 2 for a folder it can't read or a report.json edited to hold a
// bad field. The pages are written for these tests, not copied from fixtures.

import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit, folderName } from "../src/index.ts";
import { check, EXIT, type Output } from "../src/cli.ts";

const ORIGIN = "https://audit.test";
const REPO = resolve(import.meta.dirname, "../../..");

const wrap = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;
const UNLABELED = `<main><h1>Create your account</h1><form><label for="name">Full name</label><input id="name" autocomplete="name"><input id="email" type="email"><button>Create account</button></form></main>`;
const CLEAN = `<main><h1>Sign in</h1><form><label for="e">Email</label><input id="e" type="email" autocomplete="email"><button>Continue</button></form></main>`;

let browser: Browser;
let root: string;
let clean: string;
let failing: string;

/** The report folder audit writes for one page. */
async function reportFor(name: string, body: string): Promise<string> {
  const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: wrap(body) }));
  await page.goto(`${ORIGIN}/`);
  await audit(page, { name, dir: root });
  await context.close();
  return join(root, folderName({ name }));
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "ally-cli-"));
  browser = await chromium.launch();
  clean = await reportFor("clean", CLEAN);
  failing = await reportFor("failing", UNLABELED);
});
afterAll(async () => {
  await browser?.close();
  rmSync(root, { recursive: true, force: true });
});

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

/** A copy of a folder, so a test can break it without touching the others. */
function copyOf(folder: string, name: string): string {
  const copy = join(root, name);
  cpSync(folder, copy, { recursive: true });
  return copy;
}

/** The root script as a team types it. */
function npmCheck(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile("npm", ["run", "--silent", "ally-ai", "--", ...args], { cwd: REPO }, (error, stdout, stderr) => {
      done({ code: error ? Number((error as { code?: number }).code) : 0, stdout, stderr });
    });
  });
}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown> & { summary: Record<string, unknown> };

/** A copy of the failing folder whose report.json says summary.confirmed is "two". */
function editedCopy(name: string): string {
  const folder = copyOf(failing, name);
  const file = join(folder, "report.json");
  const report = readJson(file);
  report.summary.confirmed = "two";
  writeFileSync(file, JSON.stringify(report, null, 2));
  return folder;
}

describe("ally-ai check", () => {
  it("exits 0 on a report with no confirmed failure, and rewrites report.html as audit wrote it", () => {
    const html = join(clean, "report.html");
    const written = readFileSync(html, "utf8");
    rmSync(html);
    const output = captured();
    expect(check(clean, output)).toBe(EXIT.noConfirmed);
    expect(readFileSync(html, "utf8")).toBe(written);
    expect(output.stderr).toEqual([]);
    expect(output.stdout[0]).toMatch(/^No failures found/);
    expect(output.stdout[1]).toMatch(/^confirmed 0, /);
    expect(output.stdout).toContain("Chrome accessibility-tree analysis, not verified with NVDA");
  });

  it("exits 1 on a report with a confirmed failure, with one line per confirmed failure", () => {
    const output = captured();
    expect(check(failing, output)).toBe(EXIT.confirmed);
    const report = readJson(join(failing, "report.json"));
    const confirmed = report.summary.confirmed as number;
    expect(confirmed).toBeGreaterThan(0);
    const lines = output.stdout.filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(confirmed);
    for (const line of lines) expect(line).toMatch(/^- rule\.[a-z.-]+ v\d+, WCAG [\d.]+.* \(audit-1\)$/);
    expect(output.stdout[1]).toMatch(new RegExp(`^confirmed ${confirmed}, `));
  });

  it("exits 2 with a one-line reason when report.json is edited to hold a bad field, and leaves report.html alone", () => {
    const folder = editedCopy("edited");
    const html = readFileSync(join(folder, "report.html"), "utf8");

    const output = captured();
    expect(check(folder, output)).toBe(EXIT.invalid);
    expect(output.stdout).toEqual([]);
    expect(output.stderr).toHaveLength(1);
    expect(output.stderr[0]).not.toContain("\n");
    expect(output.stderr[0]).toMatch(/report\.json isn't a valid ally-ai report: summary\.confirmed: /);
    expect(readFileSync(join(folder, "report.html"), "utf8")).toBe(html);
  });

  it("exits 2 on an unknown field, a file that isn't JSON, a missing report.json, a missing folder and a file", () => {
    const unknown = copyOf(clean, "unknown-field");
    const report = readJson(join(unknown, "report.json"));
    writeFileSync(join(unknown, "report.json"), JSON.stringify({ ...report, verdict: "pass" }));
    const notJson = copyOf(clean, "not-json");
    writeFileSync(join(notJson, "report.json"), "{ half a report");
    const noReport = copyOf(clean, "no-report");
    rmSync(join(noReport, "report.json"));
    const empty = join(root, "empty");
    mkdirSync(empty);

    const cases: [string, RegExp][] = [
      [unknown, /isn't a valid ally-ai report: \(report\): .*verdict/],
      [notJson, /isn't valid JSON/],
      [noReport, /report\.json doesn't exist: this isn't a report folder audit wrote/],
      [empty, /report\.json doesn't exist/],
      [join(root, "never-written"), /never-written doesn't exist/],
      [join(clean, "report.json"), /isn't a folder/],
    ];
    for (const [folder, reason] of cases) {
      const output = captured();
      expect(check(folder, output), folder).toBe(EXIT.invalid);
      expect(output.stderr, folder).toHaveLength(1);
      expect(output.stderr[0], folder).toMatch(reason);
    }
    expect(existsSync(join(noReport, "report.html"))).toBe(true); // not rewritten from nothing
  });

  it("gives the same codes through npm run ally-ai -- check <folder>", async () => {
    const edited = editedCopy("edited-npm");
    const [zero, one, two] = await Promise.all([npmCheck("check", clean), npmCheck("check", failing), npmCheck("check", edited)]);
    expect(zero.code, zero.stderr).toBe(0);
    expect(zero.stdout).toMatch(/^No failures found/);
    expect(one.code, one.stderr).toBe(1);
    expect(one.stdout).toMatch(/^- rule\./m);
    expect(two.code).toBe(2);
    expect(two.stderr.trim().split("\n")).toHaveLength(1);
    expect(two.stderr).toMatch(/summary\.confirmed/);
  });
});
