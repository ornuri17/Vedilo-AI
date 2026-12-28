// The command line without a browser: the usage text, usage mistakes and where a relative path is
// read from. The exit codes on real report folders are in cli.browser.test.ts and compare.test.ts.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { EXIT, main, USAGE, type Output } from "../src/cli.ts";

const temp = mkdtempSync(join(tmpdir(), "ally-cli-unit-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function captured(): Output & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (line) => stdout.push(line), err: (line) => stderr.push(line) };
}

it("names both commands in the usage text", () => {
  expect(USAGE).toContain("npm run ally-ai -- check <report folder> [--json]");
  expect(USAGE).toContain("npm run ally-ai -- compare <old> <new>");
});

it("exits 2 with the usage text for no command, another command, no folder, two folders, an unknown flag, --json with no folder or --json given a value", () => {
  const mistakes = [[], ["report", "x"], ["check"], ["check", "a", "b"], ["check", "--fix", "a"], ["check", "--json"], ["--json"], ["check", "--json=yes", "a"]];
  for (const args of mistakes) {
    const output = captured();
    expect(main(args, output, temp), args.join(" ")).toBe(EXIT.invalid);
    expect(output.stderr, args.join(" ")).toHaveLength(1);
    expect(output.stderr[0], args.join(" ")).toContain(USAGE);
    expect(output.stdout).toEqual([]);
  }
});

it("exits 2 with the usage text for compare with no path, one path, three paths, --json or an unknown flag", () => {
  const mistakes = [["compare"], ["compare", "a"], ["compare", "a", "b", "c"], ["compare", "--json", "a", "b"], ["compare", "a", "b", "--json"], ["compare", "--fix", "a", "b"]];
  for (const args of mistakes) {
    const output = captured();
    expect(main(args, output, temp), args.join(" ")).toBe(EXIT.invalid);
    expect(output.stderr, args.join(" ")).toHaveLength(1);
    expect(output.stderr[0], args.join(" ")).toContain(USAGE);
    expect(output.stdout).toEqual([]);
  }
});

it("reads relative compare paths from the directory the command was typed in", () => {
  const output = captured();
  expect(main(["compare", "ally-ai-report/old", "ally-ai-report/new"], output, temp)).toBe(EXIT.invalid);
  expect(output.stderr[0]).toContain(join(temp, "ally-ai-report/old"));
});

it("reads a relative folder from the directory the command was typed in", () => {
  const output = captured();
  expect(main(["check", "ally-ai-report/missing"], output, temp)).toBe(EXIT.invalid);
  expect(output.stderr[0]).toContain(join(temp, "ally-ai-report/missing"));
});
