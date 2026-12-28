// Loads the rules and the severity map from kb/, found relative to this package (the repo's own
// knowledge base; audit is used from this repo in v1). Loaded once per process.

import { fileURLToPath } from "node:url";
import { loadRules, loadSeverity, type RuleRegistry, type SeverityMap } from "@ally-ai/kb";

const KB_DIR = fileURLToPath(new URL("../../../kb/", import.meta.url));

export interface Knowledge {
  rules: RuleRegistry;
  severity: SeverityMap;
}

let loaded: Knowledge | undefined;

/** The rules and severity map, or an error naming every file that doesn't load. */
export function knowledge(): Knowledge {
  if (loaded) return loaded;
  const rules = loadRules(`${KB_DIR}rules`);
  if (rules.issues.length > 0) throw new Error(`the rules in ${KB_DIR}rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const severity = loadSeverity(`${KB_DIR}severity`, rules.registry);
  if (!severity.ok) throw new Error(`the severity map in ${KB_DIR}severity doesn't load: ${severity.issues.join("; ")}`);
  loaded = { rules: rules.registry, severity: severity.map };
  return loaded;
}
