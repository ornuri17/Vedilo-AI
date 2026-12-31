// `judge:record`: records the model answers the checks need, measures their stability and checks
// them for drift. The requests a check makes depend on what a page run observed, so they come from
// a request log (`VEDILO_JUDGMENT_REQUEST_LOG`, written by the default port while the fixtures run;
// decision 0012). RECORD_JOBS holds requests that don't depend on a run: none yet.

import { createHash } from "node:crypto";
import { addLedgers } from "./ledger.ts";
import { canonicalJson } from "./key.ts";
import { StabilityStore } from "./cassettes.ts";
import type { LedgerSnapshot, ModelAnswer, ModelPort, ModelRequest } from "./types.ts";

export interface RecordJob {
  /** A name for the report. */
  label: string;
  request: ModelRequest;
}

/** Requests fixed in code. Empty: every check that asks a model builds its questions from a page run. */
export const RECORD_JOBS: RecordJob[] = [];

/** The jobs in a request log (one scrubbed request per line), once each. A line that isn't a request is an error. */
export function jobsFromRequestLog(text: string): RecordJob[] {
  const seen = new Set<string>();
  const jobs: RecordJob[] = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!line.trim()) continue;
    let request: ModelRequest;
    try {
      request = JSON.parse(line) as ModelRequest;
    } catch {
      throw new Error(`request log line ${index + 1} is not JSON`);
    }
    if (typeof request.ruleId !== "string" || typeof request.promptVersion !== "string" || !Array.isArray(request.questions) || typeof request.instructions !== "string") {
      throw new Error(`request log line ${index + 1} is not a model request`);
    }
    const id = createHash("sha256").update(canonicalJson(request)).digest("hex");
    if (seen.has(id)) continue;
    seen.add(id);
    jobs.push({ label: `${request.ruleId} ${id.slice(0, 8)} (${request.questions.length} questions)`, request });
  }
  return jobs;
}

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
  /** A request log to record from. */
  requests?: string;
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
    } else if (arg === "--requests") {
      const value = argv[++index];
      if (!value || value.startsWith("--")) return { error: "--requests takes the path of a request log" };
      args.requests = value;
    } else return { error: `unknown argument ${arg}. Usage: judge:record [--requests <file>] [--repeat <n>] [--check]` };
  }
  if (args.check && args.repeat > 0) return { error: "--check and --repeat can't be combined" };
  return args;
}
