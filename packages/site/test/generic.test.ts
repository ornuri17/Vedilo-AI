// The crawl runs on any site, so its source names no product, fixture or fixture data (CLAUDE.md,
// "Agnostic"). The same scan as packages/audit/test/generic.test.ts, over packages/site/src.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(new URL("../src/", import.meta.url));

// Built from parts so this file doesn't match its own patterns if it is ever scanned.
const FORBIDDEN: [string, RegExp][] = [
  ["a fixture id", new RegExp(["fx", "-?\\d"].join(""), "i")],
  ["expected.json", new RegExp(["expected", "\\.json"].join(""))],
  ["a product or brand name", new RegExp(["bright", "lane|mon", "day\\.com"].join(""), "i")],
];

const sources = readdirSync(SOURCE, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
  .map((entry) => join(entry.parentPath, entry.name));

describe("the site package source", () => {
  it("exists", () => expect(sources.length).toBeGreaterThan(0));

  for (const file of sources) {
    it(`${file.slice(SOURCE.length)} names no product or fixture`, () => {
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of FORBIDDEN) expect(pattern.test(text), `${file} mentions ${what}`).toBe(false);
    });
  }
});
