// Evidence storage. EvidenceRef.ref is the storage key. Milestone 2 stores locally under runs/,
// which is gitignored; S3-compatible storage comes later behind the same interface. Text and
// JSON are scrubbed on the way in; nothing unscrubbed is ever written.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { A11ySnapshot, EvidenceRef } from "@ally-ai/shared";
import { scrubJson, scrubSnapshot, scrubText } from "./scrub.ts";

export interface EvidenceStore {
  /** Stores bytes or text under `name` and returns the reference to cite. */
  put(kind: EvidenceRef["kind"], name: string, content: string | Uint8Array): Promise<EvidenceRef>;
  putJson(kind: EvidenceRef["kind"], name: string, value: unknown): Promise<EvidenceRef>;
  putSnapshot(name: string, snapshot: A11ySnapshot): Promise<EvidenceRef>;
  /**
   * Whether the store keeps evidence of `kind`; absent means every kind. A builder asks before it
   * stores optional evidence (screenshots), so no finding cites a file that was never written.
   */
  accepts?(kind: EvidenceRef["kind"]): boolean;
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export class LocalEvidenceStore implements EvidenceStore {
  readonly root: string;
  readonly runId: string;

  constructor(root: string, runId: string) {
    if (!SAFE_SEGMENT.test(runId)) throw new Error(`unsafe run id: ${runId}`);
    this.root = root;
    this.runId = runId;
  }

  private write(kind: EvidenceRef["kind"], name: string, content: string | Uint8Array): EvidenceRef {
    if (!SAFE_SEGMENT.test(name) || name.includes("..")) throw new Error(`unsafe evidence name: ${name}`);
    const ref = `${this.runId}/${kind}/${name}`;
    const file = join(this.root, ref);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
    return { kind, ref };
  }

  async put(kind: EvidenceRef["kind"], name: string, content: string | Uint8Array): Promise<EvidenceRef> {
    return this.write(kind, name, typeof content === "string" ? scrubText(content) : content);
  }

  async putJson(kind: EvidenceRef["kind"], name: string, value: unknown): Promise<EvidenceRef> {
    return this.write(kind, name, `${JSON.stringify(scrubJson(value), null, 2)}\n`);
  }

  async putSnapshot(name: string, snapshot: A11ySnapshot): Promise<EvidenceRef> {
    return this.write("tree_diff", name, `${JSON.stringify(scrubSnapshot(snapshot), null, 2)}\n`);
  }
}

/** Keeps scrubbed evidence in memory, for tests. The same scrubbing applies as on disk. */
export class MemoryEvidenceStore implements EvidenceStore {
  readonly runId: string;
  readonly items = new Map<string, string | Uint8Array>();

  constructor(runId: string) {
    this.runId = runId;
  }

  private keep(kind: EvidenceRef["kind"], name: string, content: string | Uint8Array): EvidenceRef {
    const ref = `${this.runId}/${kind}/${name}`;
    this.items.set(ref, content);
    return { kind, ref };
  }

  async put(kind: EvidenceRef["kind"], name: string, content: string | Uint8Array): Promise<EvidenceRef> {
    return this.keep(kind, name, typeof content === "string" ? scrubText(content) : content);
  }

  async putJson(kind: EvidenceRef["kind"], name: string, value: unknown): Promise<EvidenceRef> {
    return this.keep(kind, name, JSON.stringify(scrubJson(value)));
  }

  async putSnapshot(name: string, snapshot: A11ySnapshot): Promise<EvidenceRef> {
    return this.keep("tree_diff", name, JSON.stringify(scrubSnapshot(snapshot)));
  }
}
