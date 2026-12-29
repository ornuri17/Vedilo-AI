// Checks over the colour facts (decision #94): text contrast (1.4.3) and the contrast of a field's
// boundary (1.4.11). They are exported as CONTRAST_CHECKS but are not in CHECKS: judge() throws for
// a check whose rule isn't loaded, and the rule files land in their own card. Each reads the first
// observation with colour facts for each page (its URL) in the run. A failure is reported per
// element; where the background is unknown the page gets ONE inconclusive per rule, never a pass or
// a failure, so unknown backgrounds don't flood the inconclusive rate; what met the ratio gets one pass.

import type { BackgroundUnknownReason, BoundaryFacts, ColorFacts, Observation, TextColorFacts } from "@ally-ai/shared";
import type { Check, CheckResult } from "../types.ts";
import { contrastRatio, formatRatio, hex, isLargeText, meetsRatio, NON_TEXT_RATIO, requiredTextRatio } from "./contrast-math.ts";
import { result } from "./util.ts";

/** The first observation with colour facts for each page of the run, in run order. */
function colorPagesOf(observations: Observation[]): { observation: Observation; colors: ColorFacts }[] {
  const seen = new Set<string>();
  const out: { observation: Observation; colors: ColorFacts }[] = [];
  for (const observation of observations) {
    const colors = observation.browser.facts?.colors;
    const url = observation.browser.after.url;
    if (!colors || seen.has(url)) continue;
    seen.add(url);
    out.push({ observation, colors });
  }
  return out;
}

const REASON_TEXT: Record<BackgroundUnknownReason, string> = {
  image: "a background image",
  gradient: "a gradient",
  filter: "a filter",
  "blend-mode": "a blend mode",
  "text-shadow": "a text shadow or stroke",
  overlap: "another element painting there",
  shadow: "an inset box shadow over the background",
  scaled: "a transform or zoom that changes the text's size",
  svg: "SVG text, whose colour is its fill",
  color: "a colour that couldn't be read",
  canvas: "a dark colour scheme with no opaque background",
};

/** "3 over a gradient, 1 over a background image": how many of the unknowns had each reason. */
function reasonCounts(unknowns: { unknown?: BackgroundUnknownReason[] }[]): string {
  const counts = new Map<BackgroundUnknownReason, number>();
  for (const entry of unknowns) for (const reason of entry.unknown ?? []) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].sort(([one], [two]) => one.localeCompare(two)).map(([reason, count]) => `${count} with ${REASON_TEXT[reason]}`).join(", ");
}

const quoted = (entry: TextColorFacts) => {
  const what = entry.kind === "placeholder" ? "placeholder" : entry.kind === "value" ? "shown value" : "text";
  return entry.text ? `${what} "${entry.text}"` : `a field's ${what}`;
};

/**
 * rule.contrast.text-minimum v1 (1.4.3): visible text has 4.5:1 against its background, or 3:1 when
 * large. Text in or part of a disabled control is exempt, and text no one can see is never read.
 * A logotype can't be told from other text, so it is judged like any text (decision #94).
 */
export const textContrast: Check = {
  ruleId: "rule.contrast.text-minimum",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, colors } of colorPagesOf(observations)) {
      const judged = colors.texts.filter((entry) => !entry.disabled);
      const unknown = judged.filter((entry) => !entry.backgroundKnown);
      // The lowest ratio per element and kind: several text nodes in one link are one defect.
      const worst = new Map<string, { entry: TextColorFacts; ratio: number; required: number }>();
      let met = 0;
      judged.forEach((entry, index) => {
        if (!entry.backgroundKnown || !entry.painted || !entry.background) return;
        const ratio = contrastRatio(entry.painted, entry.background);
        const required = requiredTextRatio(entry.fontSizePx, entry.fontWeight);
        if (meetsRatio(ratio, required)) {
          met++;
          return;
        }
        const id = entry.key ? `${entry.key} ${entry.kind}` : `#${index}`;
        const current = worst.get(id);
        if (!current || ratio < current.ratio) worst.set(id, { entry, ratio, required });
      });
      for (const { entry, ratio, required } of worst.values()) {
        const size = `${isLargeText(entry.fontSizePx, entry.fontWeight) ? "large" : "normal"} text, ${Math.round(entry.fontSizePx * 100) / 100} px at weight ${entry.fontWeight}`;
        const opacity = entry.opacity < 1 ? ` (with opacity ${Math.round(entry.opacity * 1000) / 1000})` : "";
        out.push(result(this, rule, {
          observation,
          strength: "dom",
          verdict: "confirmed_failure",
          observed: `${quoted(entry)} is painted ${hex(entry.painted!)}${opacity} on ${hex(entry.background!)}: ${formatRatio(ratio)}, under the ${required}:1 ${size} needs`,
          ...(entry.key ? { element: { key: entry.key } } : {}),
        }));
      }
      const notRead = colors.textsNotRead;
      if (unknown.length > 0 || notRead > 0) {
        const parts = [
          ...(unknown.length > 0 ? [`the background of ${unknown.length} text(s) couldn't be worked out from computed styles (${reasonCounts(unknown)}); the first is ${quoted(unknown[0]!)}`] : []),
          ...(notRead > 0 ? [`${notRead} text(s) past the probe's limit weren't read`] : []),
        ];
        out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: parts.join("; ") }));
      }
      if (met > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "pass", observed: `${met} text(s) meet 4.5:1, or 3:1 for large text` }));
    }
    return out;
  },
};

type BoundaryVerdict = { verdict: CheckResult["verdict"]; observed: string } | { unknown: true } | null;

/**
 * The verdict on one field or button, or null when 1.4.11 doesn't ask about its boundary: a disabled
 * control, a checkbox or radio the browser draws itself (its look isn't the author's), and a button
 * with visible text (its text identifies it; 1.4.3 judges the text).
 */
function boundaryVerdict(control: BoundaryFacts): BoundaryVerdict {
  if (control.disabled) return null;
  if (control.kind === "field" && (control.role === "checkbox" || control.role === "radio") && control.nativeAppearance) return null;
  if (control.kind === "button" && control.hasText) return null;
  if (!control.backgroundKnown || !control.fill || !control.adjacent) return { unknown: true };
  const adjacent = control.adjacent;
  const edges = control.edges.filter((edge) => edge.widthPx >= 1).map((edge) => ({ edge, ratio: contrastRatio(edge.painted, adjacent) }));
  const best = edges.reduce<(typeof edges)[number] | undefined>((top, each) => (!top || each.ratio > top.ratio ? each : top), undefined);
  const fillRatio = contrastRatio(control.fill, adjacent);
  if (best && meetsRatio(best.ratio, NON_TEXT_RATIO)) return { verdict: "pass", observed: `its ${best.edge.side === "outline" ? "outline" : `${best.edge.side} border`} is ${formatRatio(best.ratio)} against ${hex(adjacent)}` };
  if (meetsRatio(fillRatio, NON_TEXT_RATIO)) return { verdict: "pass", observed: `its background ${hex(control.fill)} is ${formatRatio(fillRatio)} against ${hex(adjacent)}` };
  // A shadow may draw the boundary, and an icon may identify a button with no text: neither is measured here.
  if (control.shadow || control.kind === "button") return { unknown: true };
  const border = best ? `its strongest border (${best.edge.side}, ${hex(best.edge.painted)}) is ${formatRatio(best.ratio)}` : "it has no visible border";
  return { verdict: "suspected_failure", observed: `${border} and its background ${hex(control.fill)} is ${formatRatio(fillRatio)} against the ${hex(adjacent)} around it, under 3:1` };
}

/**
 * rule.contrast.non-text v1 (1.4.11): a field's boundary (a border side, its outline or its fill)
 * has 3:1 against the background next to it. A failure is at most suspected: an element other than
 * the field (a wrapper, a pseudo-element) can draw the boundary. Icon-only buttons pass on a 3:1
 * boundary; with none, their icon would have to identify them, which isn't measured, so they count
 * with the unknowns.
 */
export const nonTextContrast: Check = {
  ruleId: "rule.contrast.non-text",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, colors } of colorPagesOf(observations)) {
      let met = 0;
      const unknown: BoundaryFacts[] = [];
      for (const control of colors.boundaries) {
        const judged = boundaryVerdict(control);
        if (!judged) continue;
        if ("unknown" in judged) {
          unknown.push(control);
          continue;
        }
        if (judged.verdict === "pass") {
          met++;
          continue;
        }
        out.push(result(this, rule, { observation, strength: "dom", verdict: judged.verdict, observed: `the ${control.role}'s boundary: ${judged.observed}`, element: { key: control.key } }));
      }
      const notRead = colors.boundariesNotRead;
      if (unknown.length > 0 || notRead > 0) {
        const reasons = reasonCounts(unknown);
        const parts = [
          ...(unknown.length > 0 ? [`the boundary of ${unknown.length} control(s) couldn't be measured from computed styles${reasons ? ` (${reasons})` : ""}, or is drawn by a shadow or identified by an icon`] : []),
          ...(notRead > 0 ? [`${notRead} control(s) past the probe's limit weren't read`] : []),
        ];
        out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: parts.join("; ") }));
      }
      if (met > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "pass", observed: `${met} field(s) or button(s) have a boundary of 3:1` }));
    }
    return out;
  },
};

export const CONTRAST_CHECKS: Check[] = [textContrast, nonTextContrast];
