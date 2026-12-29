// Reads a run directory: results.json and, beside it, plans/<fixture>.json, evidence/<fixture>/
// (step traces, and the frames each stored snapshot lists) and run-meta.json. Only the results file is required. Nothing here imports the benchmark
// package: the results file is a plain contract, read with its own schema.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  FRAME_NOT_READ_REASONS,
  coverageEntrySchema,
  findingSchema,
  planApprovalSchema,
  planHash,
  planSchema,
  testFailureSchema,
  type CoverageEntry,
  type Finding,
  type FrameNotReadReason,
  type Plan,
  type PlanApproval,
  type TestFailure,
} from "@ally-ai/shared";
import { runMetaSchema, type RunMeta } from "./schema.ts";

export const RESULTS_FORMAT = "ally-ai.benchmark-results/v1";

const resultsSchema = z.strictObject({
  format: z.literal(RESULTS_FORMAT),
  runId: z.string().min(1),
  fixtures: z.array(
    z.strictObject({
      fixture: z.string().min(1),
      flows: z.array(z.strictObject({ flowId: z.string().min(1), scenario: z.string().min(1), status: z.enum(["completed", "test_failure", "parked"]) })),
      findings: z.array(z.unknown()),
      testFailures: z.array(z.unknown()),
      coverage: z.array(z.unknown()),
    }),
  ),
});

export interface FixtureInput {
  fixture: string;
  flows: { flowId: string; scenario: string; status: "completed" | "test_failure" | "parked" }[];
  findings: Finding[];
  testFailures: TestFailure[];
  coverage: CoverageEntry[];
  plan?: { plan: Plan; approval: PlanApproval | null; planHash: string };
  deviations: { flowId: string; stepId: string; tier: number; reason: string }[];
  /** The frames the fixture's stored snapshots list, each distinct one once (decision 0044). Empty when none lists a frame. */
  frames: FrameSeen[];
  /** True when the ref names a scrubbed file that exists under this fixture's evidence folder. */
  evidenceExists(ref: string): boolean;
}

/** A frame as a stored snapshot lists it: its cut and scrubbed URL, and whether it was read. */
export interface FrameSeen {
  url: string;
  read: boolean;
  reason?: FrameNotReadReason;
}

export interface RunInput {
  runId: string;
  fixtures: FixtureInput[];
  meta?: RunMeta;
  warnings: string[];
}

export class InputError extends Error {}

function readJson(file: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, "utf8")) };
  } catch (error) {
    return { ok: false, message: (error as Error).message };
  }
}

/** Parses each item on its own, so one bad item is reported and the rest are kept. */
function parseItems<T>(schema: z.ZodType<T>, items: unknown[], label: string, warnings: string[]): T[] {
  const out: T[] = [];
  items.forEach((item, index) => {
    const parsed = schema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
    else warnings.push(`${label}[${index}] left out: ${parsed.error.issues.map((issue) => `${issue.path.map(String).join(".") || "(item)"}: ${issue.message}`).join("; ")}`);
  });
  return out;
}

/** The JSON files under `dir` stored as evidence of `kind` (in a folder named for it) whose names end with `suffix`. */
function collectEvidenceFiles(dir: string, kind: string, suffix: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collectEvidenceFiles(path, kind, suffix, out);
    else if (entry.isFile() && entry.name.endsWith(suffix) && dirname(path).endsWith(`${sep}${kind}`)) out.push(path);
  }
  return out.sort();
}

const snapshotFramesShape = z.object({
  frames: z
    .array(z.object({ url: z.string(), read: z.boolean(), reason: z.enum(FRAME_NOT_READ_REASONS).optional() }))
    .optional(),
});

/**
 * The distinct frames the snapshots under `evidenceRoot` list. A snapshot that doesn't mention
 * frames is skipped unparsed, so a run from before frames reads exactly as it did.
 */
function framesSeen(evidenceRoot: string, label: string, warnings: string[]): FrameSeen[] {
  const seen = new Map<string, FrameSeen>();
  for (const file of collectEvidenceFiles(evidenceRoot, "tree_diff", ".json")) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!text.includes('"frames"')) continue;
    let parsed: ReturnType<typeof snapshotFramesShape.safeParse> | undefined;
    try {
      parsed = snapshotFramesShape.safeParse(JSON.parse(text));
    } catch {
      parsed = undefined;
    }
    if (!parsed?.success) {
      warnings.push(`${label}: snapshot ${relative(evidenceRoot, file)} couldn't be read, so the frames it lists (if any) aren't in the report`);
      continue;
    }
    for (const frame of parsed.data.frames ?? []) {
      const entry: FrameSeen = { url: frame.url, read: frame.read, ...(frame.read || frame.reason === undefined ? {} : { reason: frame.reason }) };
      seen.set(`${entry.read}\u0000${entry.url}\u0000${entry.reason ?? ""}`, entry);
    }
  }
  return [...seen.values()];
}

const deviationShape = z.object({
  flowId: z.string(),
  stepId: z.string(),
  deviation: z.object({ tier: z.number().int(), reason: z.string() }).nullable().optional(),
});

export function readRun(resultsFile: string): RunInput {
  const dir = dirname(resolve(resultsFile));
  const raw = readJson(resolve(resultsFile));
  if (!raw.ok) throw new InputError(`can't read ${resultsFile}: ${raw.message}`);
  const parsed = resultsSchema.safeParse(raw.value);
  if (!parsed.success) {
    throw new InputError(`${resultsFile} is not an ${RESULTS_FORMAT} file: ${parsed.error.issues.map((issue) => `${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`).join("; ")}`);
  }
  const warnings: string[] = [];

  let meta: RunMeta | undefined;
  const metaFile = join(dir, "run-meta.json");
  if (existsSync(metaFile)) {
    const metaRaw = readJson(metaFile);
    const metaParsed = metaRaw.ok ? runMetaSchema.safeParse(metaRaw.value) : undefined;
    if (metaParsed?.success) meta = metaParsed.data;
    else warnings.push(`run-meta.json ignored: ${metaRaw.ok ? metaParsed?.error.issues.map((issue) => `${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`).join("; ") : metaRaw.message}`);
  }

  const seen = new Set<string>();
  const fixtures: FixtureInput[] = [];
  for (const entry of parsed.data.fixtures) {
    if (seen.has(entry.fixture)) {
      warnings.push(`fixture ${entry.fixture} appears more than once; the later entry is left out`);
      continue;
    }
    seen.add(entry.fixture);
    const label = entry.fixture;
    const evidenceRoot = resolve(dir, "evidence", entry.fixture);

    let plan: FixtureInput["plan"];
    const planFile = join(dir, "plans", `${entry.fixture}.json`);
    if (existsSync(planFile)) {
      const planRaw = readJson(planFile);
      const planParsed = planRaw.ok ? z.object({ plan: planSchema, approval: planApprovalSchema.nullable().optional() }).safeParse(planRaw.value) : undefined;
      if (planParsed?.success) {
        const planValue = planParsed.data.plan as Plan;
        plan = { plan: planValue, approval: (planParsed.data.approval as PlanApproval | null | undefined) ?? null, planHash: planHash(planValue) };
      } else {
        warnings.push(`${label}: plans/${entry.fixture}.json ignored: ${planRaw.ok ? planParsed?.error.issues.map((issue) => `${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`).join("; ") : planRaw.message}`);
      }
    }

    const deviations: FixtureInput["deviations"] = [];
    for (const file of collectEvidenceFiles(evidenceRoot, "trace_step", "-trace.json")) {
      const trace = readJson(file);
      const traceParsed = trace.ok ? deviationShape.safeParse(trace.value) : undefined;
      if (!traceParsed?.success) {
        warnings.push(`${label}: trace ${relative(evidenceRoot, file)} couldn't be read, so its deviation (if any) isn't listed`);
        continue;
      }
      const { deviation } = traceParsed.data;
      if (deviation) deviations.push({ flowId: traceParsed.data.flowId, stepId: traceParsed.data.stepId, tier: deviation.tier, reason: deviation.reason });
    }

    fixtures.push({
      fixture: entry.fixture,
      flows: entry.flows,
      findings: parseItems(findingSchema, entry.findings, `${label} findings`, warnings),
      testFailures: parseItems(testFailureSchema, entry.testFailures, `${label} testFailures`, warnings),
      coverage: parseItems(coverageEntrySchema, entry.coverage, `${label} coverage`, warnings),
      plan,
      deviations,
      frames: framesSeen(evidenceRoot, label, warnings),
      evidenceExists: (ref) => {
        const file = resolve(evidenceRoot, ref);
        if (file !== evidenceRoot && !file.startsWith(evidenceRoot + sep)) return false; // a ref can't point outside the folder
        try {
          return statSync(file).isFile();
        } catch {
          return false;
        }
      },
    });
  }
  return { runId: parsed.data.runId, fixtures, meta, warnings };
}
