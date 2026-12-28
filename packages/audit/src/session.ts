// Per-test run state. Calls in one test share a session: one run id, one report folder, and a call
// counter that gives each call its own flow id (audit-1, audit-2, ...). By default there is one
// session per report folder in this process, so every call of a test adds to one report, even from
// two pages. A caller can pass its own session instead.

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { LocalEvidenceStore, MemoryEvidenceStore, type EvidenceStore } from "@ally-ai/capture";
import type { Environment } from "@ally-ai/shared";
import type { AuditResult } from "./result.ts";
import { screenshotGate, scrubbingStore } from "./scrub.ts";
import { ReportWriter } from "./write.ts";

export interface AuditSession {
  readonly runId: string;
  /** The report folder, or undefined when the session keeps its evidence in memory and writes no report. */
  readonly folder: string | undefined;
  /** Calls made so far in this session. */
  readonly calls: number;
  /** Counts a new call and returns its flow id. */
  nextFlowId(): string;
  /**
   * Where the scrubbed evidence of one call goes: evidence/<flow id>/ in the folder, or memory.
   * Screenshots are kept only with `screenshots: true`.
   */
  evidenceFor(flowId: string, options?: { screenshots?: boolean }): EvidenceStore;
  /** Adds the call's result to the report, rewritten whole, and sets the result's reportPath. */
  record(result: AuditResult, environment?: Environment): AuditResult;
}

export interface SessionOptions {
  /** Letters, digits, dot, dash and underscore; generated when absent. */
  runId?: string;
  /** The report folder to write. The session owns it: a previous report there is removed. */
  folder?: string;
  /** A store to keep evidence in instead, with no report written (for tests). Not with `folder`. */
  evidence?: EvidenceStore;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function createSession(options: SessionOptions = {}): AuditSession {
  if (options.folder !== undefined && options.evidence !== undefined) throw new Error("a session takes a report folder or an evidence store, not both");
  const runId = options.runId ?? `audit_${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14)}_${randomUUID().slice(0, 8)}`;
  if (!RUN_ID.test(runId)) throw new Error(`the run id "${runId}" may hold only letters, digits, dot, dash and underscore`);
  const writer = options.folder !== undefined ? new ReportWriter(options.folder, runId) : undefined;
  const memory = writer ? undefined : scrubbingStore(options.evidence ?? new MemoryEvidenceStore(runId));
  let calls = 0;
  return {
    runId,
    folder: writer?.folder,
    get calls() {
      return calls;
    },
    nextFlowId() {
      calls += 1;
      return `audit-${calls}`;
    },
    evidenceFor(flowId, { screenshots = false } = {}) {
      const store = writer ? scrubbingStore(new LocalEvidenceStore(writer.evidenceRoot(flowId), runId)) : memory!;
      return screenshotGate(store, screenshots);
    },
    record(result, environment) {
      if (!writer) return result;
      writer.record(result, environment);
      result.reportPath = writer.htmlFile;
      return result;
    },
  };
}

const sessions = new Map<string, AuditSession>();

/** The session that writes `folder`, made (and the folder cleared) on first use in this process. */
export function sessionForFolder(folder: string): AuditSession {
  const key = resolve(folder);
  let session = sessions.get(key);
  if (!session) {
    session = createSession({ folder: key });
    sessions.set(key, session);
  }
  return session;
}
