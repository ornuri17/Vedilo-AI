// The issue set of a blind review: the agent's findings from report.json and the vendor's issues,
// mapped once, here, into the same neutral fields (decision 0030), scrubbed, given opaque ids and
// shuffled. Which side reported each issue goes only into the key, which Or keeps.

import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { reportSchema, scrubReportText, type Report, type ReportFinding } from "@vedilo/reporting";
import { getPhase1Criterion } from "@vedilo/shared";
import { imageDataUrl } from "./images.ts";
import { refuseInsideRepo, toolRepoRoot } from "./paths.ts";
import {
  issuesSchema,
  KEY_FORMAT,
  keySchema,
  parseFormat,
  vendorIssuesSchema,
  type AdjudicationKey,
  type Issue,
  type KeyEntry,
  type ReportedByBoth,
  type VendorIssue,
  type VendorIssues,
} from "./schema.ts";

/** Input that can't make an issue set: a match to a finding the report doesn't have, an unreadable image. */
export class CollectError extends Error {
  override name = "CollectError";
}

export interface CollectInput {
  report: Report;
  vendor: VendorIssues;
  /** 64 hex characters (newSeed()). The same seed gives the same ids, set id and order. */
  seed: string;
  /** The bytes of an agent screenshot the report cites. */
  agentImage(fixture: string, ref: string): Uint8Array;
  /** The bytes of an image the vendor file names. */
  vendorImage(file: string): Uint8Array;
}

export interface IssueSet {
  setId: string;
  /** In page order. */
  issues: Issue[];
  key: AdjudicationKey;
  /** For the operator's console, never the page: agent screenshots that couldn't be read. */
  warnings: string[];
}

/** A fresh seed: 32 random bytes as hex. */
export function newSeed(): string {
  return randomBytes(32).toString("hex");
}

function hmac(seed: string, message: string): Buffer {
  return createHmac("sha256", Buffer.from(seed, "hex")).update(message).digest();
}

/** `length` base-36 characters from the HMAC of `message`. */
function opaque(seed: string, message: string, length: number): string {
  const value = hmac(seed, message).readBigUInt64BE(0) % 36n ** BigInt(length);
  return value.toString(36).padStart(length, "0");
}

export function setIdFor(seed: string): string {
  return `s-${opaque(seed, "set", 8)}`;
}

/** The source and its id go into the HMAC; only the six characters it gives reach the page. */
function issueIdFor(seed: string, source: "agent" | "vendor", sourceId: string): string {
  return `i-${opaque(seed, `issue\0${source}\0${sourceId}`, 6)}`;
}

// ----- the neutral fields -------------------------------------------------------------------

function criterion(id: string): Issue["criteria"][number] {
  const known = getPhase1Criterion(id);
  return { id, title: known?.title ?? null, level: known?.level ?? null };
}

const words = (slug: string) => {
  const spaced = slug.replace(/[-_]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

function elementWords(role: string, name: string): string {
  return `${role} "${name || "(no name)"}"`;
}

/** The title both sources get: the criteria, then the element or else the page. */
function titleFor(criteria: Issue["criteria"], where: Issue["where"]): string {
  return `${criteria.map((item) => item.title ?? item.id).join(" and ")}: ${where.element ?? where.page}`;
}

/** Where an agent finding is: its flow's scenario and the page the plan targeted. Never a flow, step or run id. */
function agentPlace(report: Report, finding: ReportFinding): string {
  const flow = report.run.flows.find((item) => item.fixture === finding.fixture && item.flowId === finding.flowId);
  const plan = report.run.plans.find((item) => item.fixture === finding.fixture)?.plan;
  const scenario = words(flow?.scenario ?? finding.flowId);
  return plan?.status === "recorded" ? `${scenario} at ${plan.value.targetUrl}` : scenario;
}

/** The capture probe names a focus pair -focused.png and -unfocused.png; the caption says which, and never the name. */
function agentCaption(ref: string): string | undefined {
  if (ref.endsWith("-unfocused.png")) return "Without keyboard focus";
  if (ref.endsWith("-focused.png")) return "With keyboard focus";
  return undefined;
}

type Draft = Omit<Issue, "id" | "title">;

function agentDraft(input: CollectInput, finding: ReportFinding, warnings: string[]): Draft {
  const element = finding.element ? elementWords(finding.element.role, finding.element.name || finding.element.text || "") : undefined;
  const images: Issue["evidence"]["images"] = [];
  // Only screenshots: the other kinds (tree_diff, computed_style, reading_stream, trace_step) are the
  // agent's machine files, which no vendor issue could have, and their refs carry a run id.
  for (const item of finding.evidence) {
    if (item.kind !== "screenshot" || !item.found) continue;
    let bytes: Uint8Array;
    try {
      bytes = input.agentImage(finding.fixture, item.ref);
    } catch (error) {
      warnings.push(`finding ${finding.id}: screenshot ${item.ref} couldn't be read (${(error as Error).message}); it was left out`);
      continue;
    }
    const caption = agentCaption(item.ref);
    images.push({ dataUrl: imageDataUrl(bytes, `screenshot ${item.ref} of finding ${finding.id}`), ...(caption ? { caption } : {}) });
  }
  return {
    criteria: finding.criteria.map((item) => criterion(item.id)),
    where: { page: agentPlace(input.report, finding), ...(element ? { element } : {}) },
    expected: finding.expected,
    observed: finding.observed,
    evidence: { images, text: [] },
  };
}

function vendorDraft(input: CollectInput, issue: VendorIssue): Draft {
  const images = (issue.evidence?.images ?? []).map((image) => {
    let bytes: Uint8Array;
    try {
      bytes = input.vendorImage(image.file);
    } catch (error) {
      throw new CollectError(`vendor issue ${issue.id}: image ${image.file} couldn't be read: ${(error as Error).message}`);
    }
    return { dataUrl: imageDataUrl(bytes, `image ${image.file} of vendor issue ${issue.id}`), ...(image.caption ? { caption: image.caption } : {}) };
  });
  return {
    criteria: issue.criteria.map(criterion),
    where: { page: issue.where.page, ...(issue.where.element ? { element: elementWords(issue.where.element.role, issue.where.element.name) } : {}) },
    expected: issue.expected,
    observed: issue.observed,
    ...(issue.steps ? { steps: issue.steps } : {}),
    evidence: { images, text: issue.evidence?.text ?? [] },
  };
}

// ----- scrubbing ----------------------------------------------------------------------------

/** Deep copy with every string through scrubReportText, except under `keep` (ids we made, image data). */
function scrubDeep<T>(value: T, keep: ReadonlySet<string>, key?: string): T {
  if (key !== undefined && keep.has(key)) return value;
  if (typeof value === "string") return scrubReportText(value) as T;
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, keep)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, scrubDeep(item, keep, name)])) as T;
  return value;
}

// Only text from the page, the vendor list and our report goes through the scrubber. What collect()
// makes itself (the set id, the issue ids, the seed, the key's format) is added after it: a random id
// can look like a secret to it (`s-ab939544` became `s-ab[code]`, issue #242) and then the key no
// longer validates (decision #242). Under the keep keys: the image bytes, and the key's finding and
// vendor ids, which would be masked as tokens (a real finding id, `audit_<14 digits>_<8 hex>-<12 hex>`,
// looks like one) and come from our own report and Or's typed list, as with scrubReport's identifier keys.
const ISSUE_KEEP = new Set(["dataUrl"]);
const KEY_KEEP = new Set(["findingId", "vendorId"]);

// ----- the set ------------------------------------------------------------------------------

/**
 * The neutral issues and the key. Agent findings (confirmed and suspected) and vendor issues each
 * become one issue; inconclusive results never do. A vendor issue with `matchedFindingId`:
 *   - matched to a confirmed or suspected finding: neither is on the page; both go in reportedByBoth;
 *   - matched to an inconclusive result: one issue, from the vendor's text, with source `both`.
 */
export function collect(input: CollectInput): IssueSet {
  const { report, vendor, seed } = input;
  const setId = setIdFor(seed);
  const warnings: string[] = [];
  const failures = new Map(report.findings.map((finding) => [finding.id, finding]));
  const inconclusive = new Map(report.inconclusive.map((finding) => [finding.id, finding]));

  const drafts: { draft: Draft; key: Omit<KeyEntry, "id" | "title" | "criteria">; hashed: [source: "agent" | "vendor", id: string] }[] = [];
  const reportedByBoth: ReportedByBoth[] = [];
  const matched = new Set<string>();

  for (const issue of vendor.issues) {
    const findingId = issue.matchedFindingId;
    if (findingId === undefined) {
      drafts.push({ draft: vendorDraft(input, issue), key: { source: "vendor", vendorId: issue.id }, hashed: ["vendor", issue.id] });
      continue;
    }
    const failure = failures.get(findingId);
    const open = inconclusive.get(findingId);
    if (failure) {
      matched.add(findingId);
      const draft = vendorDraft(input, issue);
      const title = titleFor(draft.criteria, draft.where);
      reportedByBoth.push({ findingId, vendorId: issue.id, verdict: failure.verdict as ReportedByBoth["verdict"], rule: failure.rule, criteria: issue.criteria, title });
    } else if (open) {
      drafts.push({ draft: vendorDraft(input, issue), key: { source: "both", vendorId: issue.id, findingId, verdict: open.verdict, rule: open.rule }, hashed: ["vendor", issue.id] });
    } else {
      throw new CollectError(`vendor issue ${issue.id} is matched to finding ${findingId}, which isn't in the report's findings or inconclusive results`);
    }
  }

  for (const finding of report.findings) {
    if (matched.has(finding.id)) continue;
    drafts.push({ draft: agentDraft(input, finding, warnings), key: { source: "agent", findingId: finding.id, verdict: finding.verdict, rule: finding.rule }, hashed: ["agent", finding.id] });
  }

  const entries: { issue: Issue; entry: KeyEntry; order: string }[] = [];
  const ids = new Set<string>();
  for (const { draft, key, hashed } of drafts) {
    const id = issueIdFor(seed, ...hashed);
    if (ids.has(id)) throw new CollectError(`two issues got the same id ${id}; build again with a new seed`);
    ids.add(id);
    const title = titleFor(draft.criteria, draft.where);
    const issue: Issue = { id, ...scrubDeep({ title, ...draft }, ISSUE_KEEP) };
    const entry: KeyEntry = { id, ...scrubDeep({ ...key, criteria: draft.criteria.map((item) => item.id), title }, KEY_KEEP) };
    entries.push({ issue, entry, order: hmac(seed, `order\0${id}`).toString("hex") });
  }
  entries.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));

  const issues = parseFormat(issuesSchema, entries.map((item) => item.issue), "the issue set");
  const key = parseFormat(
    keySchema,
    { format: KEY_FORMAT, setId, seed, entries: entries.map((item) => item.entry), reportedByBoth: scrubDeep(reportedByBoth, KEY_KEEP) },
    "the key",
  );
  return { setId, issues, key, warnings };
}

// ----- reading the inputs from disk -----------------------------------------------------------

function readJson(path: string, label: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new CollectError(`${label} ${path} couldn't be read: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new CollectError(`${label} ${path} is not JSON`);
  }
}

export interface Sources {
  reportFile: string;
  vendorFile: string;
  /** The repository to keep vendor files out of; by default the one this tool runs from. */
  root?: string | null;
}

/**
 * Reads and validates report.json and the vendor file, and gives the image readers collect() needs.
 * The vendor file and its images must be outside the repository. Agent screenshots are read from
 * <report folder>/evidence/<fixture>/<ref> and may not leave that folder.
 */
export function loadSources(sources: Sources): Omit<CollectInput, "seed"> {
  const root = sources.root === undefined ? toolRepoRoot() : sources.root;
  const guard = (path: string, what: "vendor file" | "vendor image") => refuseInsideRepo(path, what, root);
  const vendorFile = guard(sources.vendorFile, "vendor file");
  const reportFile = resolve(sources.reportFile);
  const report = parseFormat(reportSchema, readJson(reportFile, "The report"), `The report ${reportFile}`);
  const vendor = parseFormat(vendorIssuesSchema, readJson(vendorFile, "The vendor file"), `The vendor file ${vendorFile}`);
  const evidence = resolve(dirname(reportFile), "evidence");
  return {
    report,
    vendor,
    agentImage(fixture, ref) {
      const file = resolve(evidence, fixture, ...ref.split("/"));
      if (!file.startsWith(`${evidence}${sep}`)) throw new CollectError(`evidence ${ref} would leave the report's evidence folder`);
      return readFileSync(file);
    },
    vendorImage(file) {
      return readFileSync(guard(resolve(dirname(vendorFile), file), "vendor image"));
    },
  };
}
