// `judge:record`: records the model answers the checks need, measures their stability and checks
// them for drift. It is a thin wrapper until the checks that use the port exist: each such check
// adds its requests to RECORD_JOBS (cards after the port).

import { addLedgers } from "./ledger.ts";
import { StabilityStore } from "./cassettes.ts";
import type { LedgerSnapshot, ModelAnswer, ModelPort, ModelRequest } from "./types.ts";

export interface RecordJob {
  /** A name for the report. */
  label: string;
  request: ModelRequest;
}

/** Filled by the checks that ask a model. Empty until they exist. */
export const RECORD_JOBS: RecordJob[] = [];

export interface RecordOptions {
  /** A new port per job: the call cap is per run, and a job is one run. */
  makePort: () => ModelPort;
  jobs: RecordJob[];
  /** Extra live answers per job, kept in the stability record and never in the cassette. */
  repeat: number;
  /** Re-ask each job live and diff against its cassette. Writes nothing. */
  check: boolean;
  stability?: StabilityStore;
}

export interface RecordLine {
  label: string;
  status: "recorded" | "kept" | "drift" | "same" | "error";
  detail: string;
}

export interface RecordReport {
  lines: RecordLine[];
  ledger: LedgerSnapshot;
  ok: boolean;
}

export const verdictsOf = (answer: ModelAnswer): string => answer.answers.map((item) => `${item.id}=${item.verdict}`).join(", ");

export function runRecord(options: RecordOptions): RecordReport {
  const lines: RecordLine[] = [];
  const ledgers: LedgerSnapshot[] = [];
  const stability = options.stability ?? new StabilityStore();
  for (const job of options.jobs) {
    const port = options.makePort();
    if (options.check) {
      // `check` never writes: a job with no cassette is an error, not a recording.
      const recorded = port.recorded(job.request);
      if (!recorded.ok) {
        // Nothing to compare against, so no paid live call either.
        lines.push({ label: job.label, status: "error", detail: `no cassette to check against: ${recorded.error.message}` });
      } else {
        const live = port.sample(job.request);
        if (!live.ok) lines.push({ label: job.label, status: "error", detail: live.error.message });
        else {
          const before = verdictsOf(recorded.answer);
          const after = verdictsOf(live.answer);
          lines.push(before === after ? { label: job.label, status: "same", detail: after } : { label: job.label, status: "drift", detail: `recorded ${before}; live ${after}` });
        }
      }
    } else {
      const first = port.ask(job.request);
      if (!first.ok) lines.push({ label: job.label, status: "error", detail: first.error.message });
      else {
        const notes: string[] = [];
        for (let index = 0; index < options.repeat; index += 1) {
          const sample = port.sample(job.request);
          if (!sample.ok) {
            notes.push(sample.error.message);
            break;
          }
          stability.append(job.request.ruleId, first.key, { answer: sample.answer, usage: sample.usage });
        }
        lines.push({ label: job.label, status: notes.length > 0 ? "error" : first.source === "record" ? "recorded" : "kept", detail: notes.length > 0 ? notes.join("; ") : verdictsOf(first.answer) });
      }
    }
    ledgers.push(port.ledger());
  }
  return { lines, ledger: addLedgers(...ledgers), ok: lines.every((line) => line.status !== "error" && line.status !== "drift") };
}

export interface RecordArgs {
  repeat: number;
  check: boolean;
}

export function parseRecordArgs(argv: string[]): RecordArgs | { error: string } {
  const args: RecordArgs = { repeat: 0, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--check") args.check = true;
    else if (arg === "--repeat") {
      const value = Number(argv[++index]);
      if (!Number.isInteger(value) || value < 1 || value > 20) return { error: "--repeat takes a whole number from 1 to 20" };
      args.repeat = value;
    } else return { error: `unknown argument ${arg}. Usage: judge:record [--repeat <n>] [--check]` };
  }
  if (args.check && args.repeat > 0) return { error: "--check and --repeat can't be combined" };
  return args;
}
