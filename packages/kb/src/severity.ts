// Loads the severity map (kb/severity/README.md): a default severity per rule, plus the severity a
// finding gets when its defect stops a keyboard user completing the flow.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { SEVERITIES, type Severity } from "@ally-ai/shared";
import type { RuleRegistry } from "./load.ts";

const severitySchema = z.strictObject({
  version: z.number().int().positive(),
  defaults: z.record(z.string().regex(/^rule\./), z.enum(SEVERITIES)),
  escalations: z.strictObject({ blocksKeyboardCompletion: z.enum(SEVERITIES) }),
});

export interface SeverityMap {
  version: number;
  /** The severity of a finding under `ruleId`; `blocksKeyboardCompletion` applies the escalation. */
  severityFor(ruleId: string, options?: { blocksKeyboardCompletion?: boolean }): Severity;
}

export type SeverityLoad = { ok: true; map: SeverityMap } | { ok: false; issues: string[] };

/** Loads the highest vN.yaml in `dir`, checking it against `rules` when given. */
export function loadSeverity(dir: string, rules?: RuleRegistry): SeverityLoad {
  const versions = readdirSync(dir)
    .map((file) => /^v([1-9]\d*)\.yaml$/.exec(file))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => Number(match[1]))
    .sort((a, b) => a - b);
  const latest = versions.at(-1);
  if (latest === undefined) return { ok: false, issues: [`no severity file in ${dir}`] };
  let data: unknown;
  try {
    data = parse(readFileSync(join(dir, `v${latest}.yaml`), "utf8"));
  } catch (error) {
    return { ok: false, issues: [`v${latest}.yaml: invalid YAML: ${(error as Error).message}`] };
  }
  const parsed = severitySchema.safeParse(data);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => `v${latest}.yaml: ${issue.path.join(".")}: ${issue.message}`) };
  const map = parsed.data;
  const issues: string[] = [];
  if (map.version !== latest) issues.push(`v${latest}.yaml: version ${map.version} does not match its file name`);
  for (const id of rules?.ids() ?? []) {
    if (!map.defaults[id]) issues.push(`v${latest}.yaml: no default severity for ${id}`);
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    map: {
      version: map.version,
      severityFor(ruleId, options = {}) {
        if (options.blocksKeyboardCompletion) return map.escalations.blocksKeyboardCompletion;
        const severity = map.defaults[ruleId];
        if (!severity) throw new Error(`no default severity for ${ruleId}`);
        return severity;
      },
    },
  };
}
