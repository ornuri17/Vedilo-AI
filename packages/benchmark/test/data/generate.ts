// Regenerates the synthetic results files: npx tsx packages/benchmark/test/data/generate.ts
// A test checks that the committed files match, so they can't drift from the generator.

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadRules } from "@ally-ai/kb";
import { loadFixtures } from "../../src/fixtures.ts";
import { emptyResults, flippedResults, imperfectResults, invalidResults, perfectResults, type ResultsFile } from "../synthetic.ts";

export const RESULTS_DIR = fileURLToPath(new URL("./results/", import.meta.url));
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

export function syntheticFiles(): Record<string, ResultsFile> {
  const rules = loadRules(`${ROOT}kb/rules`).registry;
  const { fixtures } = loadFixtures(`${ROOT}fixtures`);
  return {
    "perfect.json": perfectResults(fixtures, rules),
    "imperfect.json": imperfectResults(fixtures, rules),
    "flipped.json": flippedResults(fixtures, rules),
    "empty.json": emptyResults(fixtures, rules),
    "invalid.json": invalidResults(fixtures, rules),
  };
}

export const serialize = (results: ResultsFile) => `${JSON.stringify(results, null, 2)}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  for (const [name, results] of Object.entries(syntheticFiles())) writeFileSync(`${RESULTS_DIR}${name}`, serialize(results));
  console.log(`wrote ${Object.keys(syntheticFiles()).length} files to ${RESULTS_DIR}`);
}
