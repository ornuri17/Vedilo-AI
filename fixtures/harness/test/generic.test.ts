// The harness must stay generic (milestone 2 condition 1): the same scenarios on every page, with
// targets discovered from the page. Its source may not name a fixture, read an expected.json, or
// use the benchmark's loaders for expected data, so it can't hold per-fixture logic.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE_DIR = fileURLToPath(new URL("../src", import.meta.url));

// Built from parts so this file doesn't match its own patterns if it is ever scanned.
const FORBIDDEN: [string, RegExp][] = [
  ["a fixture id", new RegExp(["fx", "-?\\d"].join(""), "i")],
  ["expected.json", new RegExp(["expected", "\\.json"].join(""))],
  ["the expected-data loaders", /\b(loadFixtures|validateSuite|buildCoverage|writeCoverage|checkCoverage|expected\w*Schema|Expected(Fixture|Defect|Pass|Entry|Element|TestFailure))\b/],
  ["a product or brand name", /brightlane|monday\.com/i],
];

const sources = readdirSync(SOURCE_DIR, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
  .map((entry) => join(entry.parentPath, entry.name));

describe("the harness source", () => {
  it("exists", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  for (const file of sources) {
    it(`${file.slice(SOURCE_DIR.length + 1)} holds no fixture-specific logic`, () => {
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of FORBIDDEN) expect(pattern.test(text), `${file} mentions ${what}`).toBe(false);
    });
  }
});
