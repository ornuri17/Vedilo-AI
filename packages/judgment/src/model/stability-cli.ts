// npm run judge:stability -w @ally-ai/judgment -- --requests <file> [--samples <n>] [--out <file>]
// Builds the stability table from the cassettes and the stability record that
// `judge:record --repeat` wrote. Reads files only: it never calls a model.

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { CassetteStore, DEFAULT_STABILITY_DIR } from "./cassettes.ts";
import { DEFAULT_MODEL_ID } from "./cli-provider.ts";
import { jobsFromRequestLog } from "./recorder.ts";
import { stabilityMarkdown, stabilityTable } from "./stability.ts";

const USAGE = "Usage: judge:stability --requests <request log> [--samples <n>, default 5] [--out <file>]";
const argv = process.argv.slice(2);
let requests: string | undefined;
let out: string | undefined;
let samples = 5;
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]!;
  const value = argv[index + 1];
  if ((arg === "--requests" || arg === "--out" || arg === "--samples") && (!value || value.startsWith("--"))) {
    console.error(`${arg} takes a value. ${USAGE}`);
    process.exit(2);
  }
  if (arg === "--requests") requests = argv[++index];
  else if (arg === "--out") out = argv[++index];
  else if (arg === "--samples") {
    samples = Number(argv[++index]);
    if (!Number.isInteger(samples) || samples < 1 || samples > 20) {
      console.error(`--samples takes a whole number from 1 to 20. ${USAGE}`);
      process.exit(2);
    }
  } else {
    console.error(`unknown argument ${arg}. ${USAGE}`);
    process.exit(2);
  }
}
if (!requests) {
  console.error(USAGE);
  process.exit(2);
}
// npm workspaces run this from the package folder; relative paths are the caller's (INIT_CWD).
const base = process.env["INIT_CWD"] ?? process.cwd();
const jobs = jobsFromRequestLog(readFileSync(resolve(base, requests), "utf8"));
const table = stabilityTable({ jobs, modelId: DEFAULT_MODEL_ID, cassettes: new CassetteStore(), stabilityDir: DEFAULT_STABILITY_DIR, minSamples: samples });
const markdown = stabilityMarkdown(table, samples);
if (out) writeFileSync(resolve(base, out), markdown);
process.stdout.write(markdown);
if (!table.complete) console.error("Incomplete: some requests have no cassette or too few samples (listed under \"Not measured\").");
process.exit(table.complete ? 0 : 1);
