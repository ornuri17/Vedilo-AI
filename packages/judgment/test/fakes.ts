// Hand-built snapshots and observations for pure unit tests of the judgment pipeline.

import { fileURLToPath } from "node:url";
import type { A11yNode, A11ySnapshot, EvidenceRef, Observation, ProbeResult } from "@ally-ai/shared";
import { loadRules, loadSeverity } from "@ally-ai/kb";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const rules = loadRules(`${ROOT}kb/rules`).registry;
const severityLoad = loadSeverity(`${ROOT}kb/severity`, rules);
if (!severityLoad.ok) throw new Error(severityLoad.issues.join("; "));
export const severity = severityLoad.map;

type NodeSpec = Partial<A11yNode> & { key: string; role: string };

/** A flat snapshot under a root; every node is a child of the root unless it names a parent. */
export function fakeSnapshot(specs: NodeSpec[], focusedKey = "root"): A11ySnapshot {
  const nodes: Record<string, A11yNode> = {
    root: { key: "root", role: "RootWebArea", name: "", description: "", nameSource: "none", states: {}, relations: { labelledBy: [], describedBy: [], errorMessage: [], controls: [] }, children: [], treePath: "document" },
  };
  for (const spec of specs) {
    nodes[spec.key] = {
      name: "",
      description: "",
      nameSource: spec.name ? "label" : "none",
      states: {},
      relations: { labelledBy: [], describedBy: [], errorMessage: [], controls: [] },
      children: [],
      treePath: `${spec.role}[${spec.name ?? ""}]`,
      parent: "root",
      ...spec,
    };
  }
  for (const node of Object.values(nodes)) if (node.parent) nodes[node.parent]!.children.push(node.key);
  return {
    url: "https://test.invalid/",
    takenAt: "2026-11-02T00:00:00.000Z",
    viewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0 },
    focusedKey,
    rootKey: "root",
    nodes,
    order: Object.keys(nodes),
  };
}

let step = 0;

export function fakeObservation({
  scenario,
  after,
  before,
  probes = [],
  flowId = `f-${scenario}`,
  evidence = [{ kind: "tree_diff", ref: `fake/${scenario}-${(step += 1)}.json` }],
}: {
  scenario: string;
  after: A11ySnapshot;
  before?: A11ySnapshot;
  probes?: ProbeResult[];
  flowId?: string;
  evidence?: EvidenceRef[];
}): Observation {
  const observation: Observation = {
    context: { runId: "run_test", flowId, stepId: `s${(step += 1)}`, scenario, intent: scenario, timestamp: "2026-11-02T00:00:00.000Z" },
    browser: { after, probes, evidence },
    assistiveTechnology: { utterances: [] },
    environment: { browser: "test", userAgent: "test", viewport: { width: 1280, height: 800 }, locale: "en-US", timezone: "UTC", featureFlags: [] },
  };
  if (before) observation.browser.before = before;
  return observation;
}
