// Test helpers for `ally-ai.findings/v1` documents.

import type { FindingsDocument } from "../src/index.ts";

/**
 * The document with every `evidence[].path` taken out. The paths are built after the scrub, on
 * purpose (decision 0023): a path holds our own run id, and the scrub would mask a run of 6 to 8
 * digits in it as a one-time code. So a "nothing left to scrub" check compares this instead, and
 * the paths are checked on their own (the exact file in the folder).
 */
export function withoutPaths(document: FindingsDocument) {
  const strip = <T extends { path: unknown }>(items: T[]) => items.map(({ path: _path, ...item }) => item);
  return {
    ...document,
    findings: document.findings.map((finding) => ({ ...finding, evidence: strip(finding.evidence) })),
    testFailures: document.testFailures.map((failure) => ({ ...failure, evidence: strip(failure.evidence) })),
  };
}
