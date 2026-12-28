// Check for rule.reading.meaningful-sequence v1 (1.3.2). Comments map requiredEvidence lines to code.

import type { A11ySnapshot, Bounds, Observation, ReadingStream } from "@ally-ai/shared";
import type { Check, CheckResult } from "../types.ts";
import { describe, isWithin, landmarkOf, normalize, result, streamOf } from "./util.ts";

// Positions are compared with a small tolerance so that touching boxes don't count as overlapping.
const TOLERANCE = 2;
const isAbove = (a: Bounds, b: Bounds) => a.y + a.height <= b.y + TOLERANCE;

interface Belonging {
  control: string;
  /** Index of the first stream item of the instruction, label or error. */
  textIndex: number;
  textBounds?: Bounds;
  kind: "description" | "error" | "label";
}

/** The stream positions of the text that belongs to each control: its description, error and label. */
function belongings(snapshot: A11ySnapshot, stream: ReadingStream): Belonging[] {
  const out: Belonging[] = [];
  const firstItemWithin = (key: string) => stream.items.findIndex((item) => isWithin(snapshot, item.key, key));
  for (const [controlIndex, item] of stream.items.entries()) {
    if (item.kind !== "control") continue;
    const node = snapshot.nodes[item.key];
    if (!node) continue;
    const related: [string, Belonging["kind"]][] = [
      ...node.relations.describedBy.flatMap((target) => (target.key ? [[target.key, "description"] as [string, Belonging["kind"]]] : [])),
      ...node.relations.errorMessage.flatMap((target) => (target.key ? [[target.key, "error"] as [string, Belonging["kind"]]] : [])),
      ...node.relations.labelledBy.flatMap((target) => (target.key ? [[target.key, "label"] as [string, Belonging["kind"]]] : [])),
    ];
    for (const [key, kind] of related) {
      const textIndex = firstItemWithin(key);
      if (textIndex < 0) continue; // not in the reading stream, so not read in sequence at all
      const textBounds = snapshot.nodes[key]?.bounds ?? stream.items[textIndex]!.bounds;
      out.push(textBounds ? { control: item.key, textIndex, textBounds, kind } : { control: item.key, textIndex, kind });
    }
    // A native label read apart from its control (the walker merges one read just before it).
    if (node.nameSource === "label" && node.name.trim()) {
      const name = normalize(node.name);
      const candidates = stream.items.flatMap((other, index) => (other.kind === "text" && normalize(other.text) === name ? [index] : []));
      const nearest = candidates.sort((a, b) => Math.abs(a - controlIndex) - Math.abs(b - controlIndex))[0];
      if (nearest !== undefined) {
        const textBounds = stream.items[nearest]!.bounds;
        out.push(textBounds ? { control: item.key, textIndex: nearest, textBounds, kind: "label" } : { control: item.key, textIndex: nearest, kind: "label" });
      }
    }
  }
  return out;
}

/** rule.reading.meaningful-sequence v1. Results cite the control whose text is out of sequence. */
export const meaningfulSequence: Check = {
  ruleId: "rule.reading.meaningful-sequence",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    const judged = new Set<string>();
    for (const observation of observations) {
      out.push(...judgeView(this, rule, observation, judged));
    }
    return out;
  },
};

function judgeView(check: Check, rule: Parameters<Check["run"]>[1], observation: Observation, judged: Set<string>): CheckResult[] {
  const out: CheckResult[] = [];
  const snapshot = observation.browser.after;
  const stream = streamOf(observation);
  // appliesWhen: content whose meaning depends on order, such as a control with an instruction, label or error.
  for (const belonging of belongings(snapshot, stream)) {
    const pairKey = `${belonging.control}|${belonging.kind}|${normalize(stream.items[belonging.textIndex]!.text)}`;
    if (judged.has(pairKey)) continue; // each pair is judged once per run, at its first sighting
    judged.add(pairKey);
    const control = snapshot.nodes[belonging.control]!;
    const element = { key: control.key, snapshot };
    // pass (departures that don't change meaning): a control in another landmark than the text is
    // self-contained content, so it doesn't count as one the text was read after. The text's own
    // control always counts, wherever the text is. Text and controls outside every landmark share one region.
    const textLandmark = landmarkOf(snapshot, stream.items[belonging.textIndex]!.key);
    const readBefore = stream.items
      .slice(0, belonging.textIndex)
      .filter((item) => item.kind === "control" && (item.key === belonging.control || landmarkOf(snapshot, item.key) === textLandmark));
    if (!belonging.textBounds || readBefore.some((item) => !(snapshot.nodes[item.key]?.bounds ?? item.bounds))) {
      // inconclusiveWhen: on-screen positions can't be recorded.
      out.push(result(check, rule, { observation, element, verdict: "inconclusive", strength: "dom", observed: `the ${belonging.kind} of ${describe(control)} or a control read before it has no on-screen position` }));
      continue;
    }
    // suspected: the instruction, label or error is read after a control (its own, or the action
    // that follows it) while on screen it sits above that control.
    const overtaken = readBefore.find((item) => isAbove(belonging.textBounds!, (snapshot.nodes[item.key]?.bounds ?? item.bounds)!));
    const text = stream.items[belonging.textIndex]!.text;
    if (overtaken) {
      const other = snapshot.nodes[overtaken.key]!;
      out.push(result(check, rule, {
        observation,
        element,
        verdict: "suspected_failure",
        strength: "dom",
        confidence: 0.8,
        assumptions: [`the visual position of "${text.slice(0, 60)}" reflects the order its author intended`],
        observed: `the ${belonging.kind} of ${describe(control)}, "${text.slice(0, 60)}", is read after ${other.key === control.key ? "that control" : describe(other)} but is shown above it`,
      }));
    } else {
      // pass: the reading stream follows the visual order for this text.
      out.push(result(check, rule, { observation, element, verdict: "pass", strength: "dom", observed: `the ${belonging.kind} of ${describe(control)} is read in the same order it is shown` }));
    }
  }
  return out;
}

export const READING_CHECKS: Check[] = [meaningfulSequence];
