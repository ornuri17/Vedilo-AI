// Copied from fixtures/harness/test/generic.test.ts, which stays as it is (it is under fixtures/).
// The audit package runs on a team's own pages, so its source must stay generic too: it may not
// name a fixture, read an expected.json, use the benchmark's loaders for expected data, or name a
// product, so it can't hold per-fixture or per-customer logic. The coding-agent skill
// (skill/SKILL.md) is held to the same rule.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE_DIRS = ["packages/audit/src", "packages/audit/skill"].map((dir) => join(ROOT, dir)).filter((dir) => existsSync(dir));

// Built from parts so this file doesn't match its own patterns if it is ever scanned.
const FORBIDDEN: [string, RegExp][] = [
  ["a fixture id", new RegExp(["fx", "-?\\d"].join(""), "i")],
  ["expected.json", new RegExp(["expected", "\\.json"].join(""))],
  ["the expected-data loaders", /\b(loadFixtures|validateSuite|buildCoverage|writeCoverage|checkCoverage|expected\w*Schema|Expected(Fixture|Defect|Pass|Entry|Element|TestFailure))\b/],
  ["a product or brand name", /brightlane|monday\.com/i],
];

const sources = SOURCE_DIRS.flatMap((dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".md")))
    .map((entry) => join(entry.parentPath, entry.name)),
);

describe("the audit package source", () => {
  it("exists", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  for (const file of sources) {
    it(`${file.slice(ROOT.length)} holds no fixture-specific logic`, () => {
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of FORBIDDEN) expect(pattern.test(text), `${file} mentions ${what}`).toBe(false);
    });
  }
});
