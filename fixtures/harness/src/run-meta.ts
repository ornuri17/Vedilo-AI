// The run record the harness writes beside results.json: when the run started and ended, what the
// model calls cost and the environment it ran in (decision 0018). The report reads it and shows
// "not recorded" without it. results.json itself is unchanged by it.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addLedgers, type LedgerSnapshot } from "@ally-ai/judgment";
import { RUN_META_FORMAT, runMetaSchema, scrubReport, type RunMeta } from "@ally-ai/reporting";
import type { Environment } from "@ally-ai/shared";

export const RUN_META_FILE = "run-meta.json";

export interface RunRecord {
  runId: string;
  startedAt: Date;
  finishedAt: Date;
  /** One per model port the run used (the harness makes one per page). Replayed calls count at their recorded usage. */
  ledgers: LedgerSnapshot[];
  environment: Environment;
}

/** The run-meta document, scrubbed like the report and checked against the schema the report reads it with. */
export function runMeta(record: RunRecord): RunMeta {
  const ledger = addLedgers(...record.ledgers);
  return runMetaSchema.parse(
    scrubReport({
      format: RUN_META_FORMAT,
      runId: record.runId,
      startedAt: record.startedAt.toISOString(),
      finishedAt: record.finishedAt.toISOString(),
      durationMs: Math.max(0, record.finishedAt.getTime() - record.startedAt.getTime()),
      cost: { usd: ledger.costUsd, modelCalls: ledger.calls, inputTokens: ledger.inputTokens, outputTokens: ledger.outputTokens },
      environment: record.environment,
    }),
  );
}

/** Writes run-meta.json into `dir`, the folder of results.json, and returns its path. */
export function writeRunMeta(dir: string, record: RunRecord): string {
  const file = join(dir, RUN_META_FILE);
  writeFileSync(file, `${JSON.stringify(runMeta(record), null, 2)}\n`);
  return file;
}
