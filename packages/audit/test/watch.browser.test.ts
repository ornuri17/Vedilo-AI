// `ally-ai watch` on runs audit(page) really wrote: a benchmark fixture page, served from fixtures/
// and never edited, and a copy of it in a temp folder with the email field's label taken away. Six
// nights, clean, broken, broken, clean, broken, clean, each copied into the runs folder as a night's
// ally-ai-report/ would be, with `npm run ally-ai -- watch` after each one: no baseline, then the
// field's findings new (exit 1), still open, and flaky once they go away after a clean night before
// them (two flips, decision 0052; exit 0). The last two nights alone (--last 2) show them fixed. The
// trend counts them on the broken nights only.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { startFixtureServer, type FixtureServer } from "@ally-ai/benchmark";
import { findingKey, reportSchema, type Report } from "@ally-ai/reporting";
import { audit } from "../src/index.ts";
import { EXIT, NO_BASELINE } from "../src/cli.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const FIXTURE = "fx-01";
const PAGE = join(REPO, "fixtures", FIXTURE, "index.html");
const LABEL = '<label for="email">Work email</label>';
const TEST = "sign-up-form";
const NIGHTS = ["clean", "broken", "broken", "clean", "broken", "clean"] as const;

const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const pageHash = sha(PAGE);

let browser: Browser;
let original: FixtureServer;
let changed: FixtureServer;
let temp: string;
/** Where each night's ally-ai-report/ is written, before it is copied into the runs folder. */
let nights: string;
let runs: string;
const reports: Report[] = [];

beforeAll(async () => {
  temp = mkdtempSync(join(tmpdir(), "ally-watch-"));
  const copy = join(temp, "pages", FIXTURE);
  mkdirSync(copy, { recursive: true });
  const html = readFileSync(PAGE, "utf8");
  expect(html).toContain(LABEL);
  writeFileSync(join(copy, "index.html"), html.replace(LABEL, ""));

  browser = await chromium.launch();
  original = await startFixtureServer(join(REPO, "fixtures"));
  changed = await startFixtureServer(join(temp, "pages"));
  nights = join(temp, "nights");
  runs = join(temp, "runs");
  mkdirSync(runs);
  for (const [index, night] of NIGHTS.entries()) {
    const root = join(nights, `run-${index + 1}`);
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto((night === "clean" ? original : changed).pageUrl(FIXTURE));
    await audit(page, { name: TEST, dir: root });
    await context.close();
    reports.push(reportSchema.parse(JSON.parse(readFileSync(join(root, TEST, "report.json"), "utf8"))));
  }
}, 300_000);
afterAll(async () => {
  await browser?.close();
  await original?.close();
  await changed?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** Runs `npm run ally-ai -- watch` on the runs folder, with any more arguments. */
function watchCommand(...more: string[]): Promise<{ code: number; stdout: string[]; stderr: string }> {
  return new Promise((done) => {
    execFile("npm", ["run", "--silent", "ally-ai", "--", "watch", runs, ...more], { cwd: REPO }, (error, out, err) =>
      done({ code: error ? Number((error as { code?: number }).code) : 0, stdout: out.trimEnd().split("\n"), stderr: err }),
    );
  });
}

/** Copies night `n` (1-based) into the runs folder, as a nightly job would, and watches. */
function night(n: number) {
  cpSync(join(nights, `run-${n}`), join(runs, `run-${n}`), { recursive: true });
  return watchCommand();
}

const keys = (report: Report) => new Set([...report.findings, ...report.inconclusive].map((finding) => findingKey(TEST, finding)));
/** The findings the unlabeled field adds: in a broken night's report, not in a clean one's. */
const fieldFindings = () => [...reports[1]!.findings, ...reports[1]!.inconclusive].filter((finding) => !keys(reports[0]!).has(findingKey(TEST, finding)));
/** The finding lines of one section of the text. */
function section(stdout: string[], title: RegExp): string[] {
  const at = stdout.findIndex((line) => title.test(line));
  if (at < 0) return [];
  const end = stdout.findIndex((line, index) => index > at + 1 && !line.startsWith("- "));
  return stdout.slice(at + 2, end < 0 ? undefined : end);
}
/** The trend table: its run names, and the cells of each criterion's row. */
function trend(stdout: string[]): { runs: string[]; rows: Map<string, string[]> } {
  const cells = (line: string) => line.slice(2, -2).split(" | ").map((cell) => cell.replace(/`/g, ""));
  const header = stdout.find((line) => line.startsWith("| Criterion |"));
  const rows = stdout.filter((line) => /^\| `[\d.]+` \|/.test(line)).map(cells);
  return { runs: header ? cells(header).slice(1) : [], rows: new Map(rows.map(([criterion, ...counts]) => [criterion!, counts])) };
}

it("tracks the unlabeled field over six nights: no baseline, new, still open, then flaky, with the trend", async () => {
  // The audits themselves: the same page gives the same findings, and the copy adds the field's, all confirmed.
  for (const [index, kind] of NIGHTS.entries()) expect(keys(reports[index]!), `run-${index + 1}`).toEqual(keys(reports[kind === "clean" ? 0 : 1]!));
  const field = fieldFindings();
  expect(field.length).toBeGreaterThanOrEqual(2);
  expect(field.every((finding) => finding.verdict === "confirmed_failure")).toBe(true);
  const fieldLine = (line: string) => field.some((finding) => line.includes(`\`${finding.rule.id}\``) && line.includes(`\`${finding.element!.treePath}\``));
  const clean = keys(reports[0]!).size;
  /** Each criterion's row: the clean count on clean nights, plus the field's findings that name it on broken ones; a gap stays a gap. */
  const expectTrend = (stdout: string[], names: string[]) => {
    const { runs: header, rows } = trend(stdout);
    expect(header).toEqual(names);
    expect(rows.size).toBeGreaterThan(0);
    let counted = 0;
    for (const [criterion, cells] of rows) {
      const added = field.filter((finding) => finding.criteria.some(({ id }) => id === criterion)).length;
      if (added > 0) counted += 1;
      const at = (name: string) => NIGHTS[Number(name.replace("run-", "")) - 1];
      if (cells.every((cell) => cell === "–")) {
        expect(added, criterion).toBe(0);
        continue;
      }
      const base = Number(cells[names.findIndex((name) => at(name) === "clean")]);
      expect(cells, criterion).toEqual(names.map((name) => String(at(name) === "clean" ? base : base + added)));
    }
    expect(counted).toBeGreaterThan(0);
  };

  const first = await night(1);
  expect(first.code).toBe(EXIT.noConfirmed);
  expect(first.stdout).toContain(`${NO_BASELINE}.`);

  const broken = await night(2);
  expect(broken.code).toBe(EXIT.confirmed);
  expect(broken.stdout[0]).toBe(`### Ally AI watch: ${field.length} new confirmed findings in \`run-2\``);
  const added = section(broken.stdout, /^\*\*New \(\d+\)\*\*$/);
  expect(added).toHaveLength(field.length);
  for (const line of added) expect(fieldLine(line), line).toBe(true);
  expectTrend(broken.stdout, ["run-1", "run-2"]);

  const again = await night(3);
  expect(again.code).toBe(EXIT.noConfirmed);
  expect(again.stdout).toEqual([`Nothing new or fixed since \`run-2\`: ${clean + field.length} still open, 0 flaky, 0 not checked.`]);

  // Gone the night after two sightings that followed a clean night: two flips, so flaky, not fixed (decision 0052).
  for (const n of [4, 5, 6]) {
    const flicker = await night(n);
    expect(flicker.code, `run-${n}`).toBe(EXIT.noConfirmed);
    expect(flicker.stdout, `run-${n}`).toEqual([`Nothing new or fixed since \`run-${n - 1}\`: ${clean} still open, ${field.length} flaky, 0 not checked.`]);
    expect(flicker.stderr, `run-${n}`).not.toMatch(/warning/);
  }

  // The last two nights alone, broken then clean: one flip, so fixed, and the trend over them.
  const window = await watchCommand("--last", "2");
  expect(window.code).toBe(EXIT.noConfirmed);
  expect(window.stdout[0]).toBe("### Ally AI watch: no new confirmed finding in `run-6`");
  const gone = section(window.stdout, /^\*\*Fixed \(\d+\)\*\*$/);
  expect(gone).toHaveLength(field.length);
  for (const line of gone) expect(fieldLine(line), line).toBe(true);
  expectTrend(window.stdout, ["run-5", "run-6"]);

  expect(sha(PAGE)).toBe(pageHash);
});
