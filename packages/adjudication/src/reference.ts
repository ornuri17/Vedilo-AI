// The reference set (feature #73, card D): a few real pages, each with a person's audit of its
// violations, Vedilo's report and, once the blind review is done, the merged adjudication file. It is
// the measure of the share of a real page's violations Vedilo finds. The pages, the audits and the
// index itself are customer data and stay outside this repository (CLAUDE.md, "Data hygiene"): the
// repo holds only this format, the code that reads it and tests on synthetic files.
//
// ally-ai.reference-set/v1 is a JSON file Or keeps beside the audits. Its paths are relative to its
// own folder, or absolute, and every one of them, like the index, must be outside the repository.

import { dirname, resolve } from "node:path";
import { scrubReportText } from "@vedilo/reporting";
import { z } from "zod";
import { readJson } from "./merge.ts";
import { refuseInsideRepo, toolRepoRoot, type GuardedPath } from "./paths.ts";
import { FormatError, parseFormat } from "./schema.ts";

export const REFERENCE_SET_FORMAT = "ally-ai.reference-set/v1";

/**
 * Where the human audit comes from: a vendor's audit, the published list of a demo page built with
 * known defects, or a site's own accessibility statement.
 */
export const REFERENCE_SOURCES = ["vendor", "published-demo", "statement"] as const;
export type ReferenceSource = (typeof REFERENCE_SOURCES)[number];

const text = z.string().refine((value) => value.trim().length > 0, "must not be empty");

const referencePageSchema = z.strictObject({
  /** Or's name for the page, printed by the commands. Short, so it can't carry a pasted document. */
  label: text.pipe(z.string().max(80, "must be at most 80 characters")),
  source: z.enum(REFERENCE_SOURCES, { error: `must be one of ${REFERENCE_SOURCES.join(", ")}` }),
  /** The person's audit, in ally-ai.vendor-issues/v1. */
  audit: text,
  /** Vedilo's report.json for the page. */
  report: text,
  /** The merged adjudication file (ally-ai.adjudication-merged/v1). Absent until the page's blind review is merged. */
  merged: text.optional(),
});

export const referenceSetSchema = z
  .strictObject({
    format: z.literal(REFERENCE_SET_FORMAT, { error: `format must be "${REFERENCE_SET_FORMAT}"` }),
    pages: z.array(referencePageSchema).min(1, "must list at least one page"),
  })
  .superRefine((set, ctx) => {
    // A label names a page in the output, and a merged file counted twice would count its known
    // violations twice, so neither may repeat.
    for (const field of ["label", "merged"] as const) {
      const seen = new Set<string>();
      set.pages.forEach((page, index) => {
        const value = page[field];
        if (value === undefined) return;
        if (seen.has(value)) ctx.addIssue({ code: "custom", message: `duplicate ${field} ${value}`, path: ["pages", index, field] });
        seen.add(value);
      });
    }
  });
export type ReferenceSetFile = z.infer<typeof referenceSetSchema>;

/** Text from Or's files or the tested page, safe for the console: scrubbed, with control characters taken out. */
export const printable = (value: string) => scrubReportText(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();

/** One page of the index, with every path absolute and checked to be outside the repository. */
export interface ReferencePage {
  label: string;
  source: ReferenceSource;
  audit: string;
  report: string;
  merged?: string;
}

export interface ReferenceSet {
  /** The index file itself, absolute. */
  file: string;
  pages: ReferencePage[];
}

/** An index that can't be read: missing or not JSON. A wrong format is a FormatError. */
export class ReferenceSetError extends Error {
  override name = "ReferenceSetError";
}

/**
 * Reads and checks the index at `path`. The index and every path it names are refused inside the
 * repository (`root`, by default the one this tool runs from) before anything is read.
 */
export function readReferenceSet(path: string, root: string | null = toolRepoRoot()): ReferenceSet {
  const file = refuseInsideRepo(path, "reference-set index", root);
  const read = readJson(file);
  if (!read.ok) throw new ReferenceSetError(`The reference-set index ${file} ${read.reason}.`);
  const index = parseFormat(referenceSetSchema, read.value, `The reference-set index ${file}`);
  const folder = dirname(file);
  const guard = (relative: string, what: GuardedPath) => refuseInsideRepo(resolve(folder, relative), what, root);
  const pages = index.pages.map((page): ReferencePage => {
    const merged = page.merged === undefined ? undefined : guard(page.merged, "merged file");
    return {
      label: page.label,
      source: page.source,
      audit: guard(page.audit, "human audit file"),
      report: guard(page.report, "report file"),
      ...(merged === undefined ? {} : { merged }),
    };
  });
  // Two relative spellings of one merged file pass the schema's check, so it runs again on the real paths.
  const mergedFiles = pages.flatMap((page) => (page.merged === undefined ? [] : [page.merged]));
  const repeated = mergedFiles.find((merged, index) => mergedFiles.indexOf(merged) !== index);
  if (repeated !== undefined) throw new FormatError(`The reference-set index ${file} is not valid: the merged file ${repeated} is listed for two pages`);
  return { file, pages };
}
