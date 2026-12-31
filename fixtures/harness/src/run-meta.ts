// The run record the harness writes beside results.json: when the run started and ended, what the
// model calls cost, the environment it ran in (decision 0018) and every model question a page asked
// that got no answer (issue #239). The report reads it and shows "not recorded" without it.
// results.json itself is unchanged by it.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addLedgers, type LedgerSnapshot, type ModelPort, type ModelRequest, type ModelResult } from "@vedilo/judgment";
import { RUN_META_FORMAT, runMetaSchema, scrubReport, type RunMeta } from "@vedilo/reporting";
import type { Environment } from "@vedilo/shared";

export const RUN_META_FILE = "run-meta.json";

export interface RunRecord {
  runId: string;
  startedAt: Date;
  finishedAt: Date;
  /** One per model port the run used (the harness makes one per page). Replayed calls count at their recorded usage. */
  ledgers: LedgerSnapshot[];
  environment: Environment;
  /** Every model question that got no answer, in page order. */
  modelProblems: ModelProblem[];
}

/**
 * A model question with no answer, so the results it fed are inconclusive: a replay miss, a stale or
 * invalid cassette, a call past the cap or a failed live call. `model_off` is not one: a run with the
 * model off asks nothing on purpose.
 */
export interface ModelProblem {
  fixture: string;
  ruleId: string;
  kind: string;
  cassetteKey?: string;
}

/**
 * The port `judge` gets for one page, and the problems it noted: every answer the port didn't give,
 * with the page and the request key, so the run can name the cassette to record.
 */
export function watchModelPort(port: ModelPort, fixture: string): { port: ModelPort; problems: ModelProblem[] } {
  const problems: ModelProblem[] = [];
  const watch = (request: ModelRequest, reply: ModelResult): ModelResult => {
    if (!reply.ok && reply.error.kind !== "model_off") {
      problems.push({ fixture, ruleId: request.ruleId, kind: reply.error.kind, ...(reply.error.key ? { cassetteKey: reply.error.key } : {}) });
    }
    return reply;
  };
  return {
    problems,
    port: {
      mode: port.mode,
      ask: (request) => watch(request, port.ask(request)),
      recorded: (request) => watch(request, port.recorded(request)),
      sample: (request) => port.sample(request),
      ledger: () => port.ledger(),
    },
  };
}

/** One line per problem, naming the page, the rule, what went wrong and the key. */
export function describeModelProblem(problem: ModelProblem): string {
  return `${problem.fixture}: ${problem.ruleId} ${problem.kind}${problem.cassetteKey ? ` (key ${problem.cassetteKey})` : ""}`;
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
      modelProblems: record.modelProblems,
    }),
  );
}

/** Writes run-meta.json into `dir`, the folder of results.json, and returns its path. */
export function writeRunMeta(dir: string, record: RunRecord): string {
  const file = join(dir, RUN_META_FILE);
  writeFileSync(file, `${JSON.stringify(runMeta(record), null, 2)}\n`);
  return file;
}
