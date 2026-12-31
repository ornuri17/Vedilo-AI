import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRules } from "@vedilo/kb";
import { LOCK_FILE, loadFixtures } from "../src/fixtures.ts";
import { readTargets } from "../src/metrics.ts";
import { parseResults } from "../src/results.ts";
import type { ResultsFile } from "./synthetic.ts";

export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const RULES_DIR = join(ROOT, "kb/rules");
export const FIXTURES_DIR = join(ROOT, "fixtures");
export const TARGETS_FILE = join(ROOT, "packages/benchmark/targets.json");
export const RESULTS_DIR = join(ROOT, "packages/benchmark/test/data/results");

export const rules = loadRules(RULES_DIR).registry;
export const suite = loadFixtures(FIXTURES_DIR).fixtures;
export const targets = readTargets(TARGETS_FILE);

export const load = (results: ResultsFile | unknown, source = "results.json") => parseResults(results, source, rules, suite);

/** A throwaway copy of the fixtures directory, for tests that break it on purpose. */
export function copyFixtures(): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-fixtures-"));
  // Pages and expected files only: the self-checks and harness are test code, and the repository's
  // lock is left out so tests can edit copies freely (the lock's own test writes a fresh one).
  const skip = (source: string) => /[\\/](selfcheck|harness)([\\/]|$)/.test(source) || basename(source) === LOCK_FILE;
  cpSync(FIXTURES_DIR, dir, { recursive: true, filter: (source) => !skip(source) });
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
