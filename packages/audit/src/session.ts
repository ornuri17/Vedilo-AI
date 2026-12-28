// Per-test run state. Calls in one test share a session: one run id, one evidence store, and a
// call counter that gives each call its own flow id (audit-1, audit-2, ...). A session is made per
// page on first use unless the caller passes one.

import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { MemoryEvidenceStore, type EvidenceStore } from "@ally-ai/capture";

export interface AuditSession {
  readonly runId: string;
  readonly evidence: EvidenceStore;
  /** Calls made so far in this session. */
  readonly calls: number;
  /** Counts a new call and returns its flow id. */
  nextFlowId(): string;
}

export interface SessionOptions {
  /** Letters, digits, dot, dash and underscore; generated when absent. */
  runId?: string;
  /** Where scrubbed evidence goes; in memory when absent (writing a report folder comes later). */
  evidence?: EvidenceStore;
}

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function createSession(options: SessionOptions = {}): AuditSession {
  const runId = options.runId ?? `audit_${new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14)}_${randomUUID().slice(0, 8)}`;
  if (!RUN_ID.test(runId)) throw new Error(`the run id "${runId}" may hold only letters, digits, dot, dash and underscore`);
  const evidence = options.evidence ?? new MemoryEvidenceStore(runId);
  let calls = 0;
  return {
    runId,
    evidence,
    get calls() {
      return calls;
    },
    nextFlowId() {
      calls += 1;
      return `audit-${calls}`;
    },
  };
}

const sessions = new WeakMap<Page, AuditSession>();

/** The session of `page`, made on first use. */
export function sessionFor(page: Page): AuditSession {
  let session = sessions.get(page);
  if (!session) {
    session = createSession();
    sessions.set(page, session);
  }
  return session;
}
