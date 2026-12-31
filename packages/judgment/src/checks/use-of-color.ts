// 1.4.1 Use of Color, for links inside a sentence (decision #193; wave 2 card 3 of #70), over the link
// cue facts. A link is told apart from the text around it by colour alone (failure F73) when it shows
// nothing else at rest (no decoration line the text lacks, no border, background, shadow, outline,
// generated content, or other weight or style) and either its colour is under 3:1 against the text's,
// or it is 3:1 or more but shows no other cue when hovered or when focused (technique G183 asks for
// both). Where the colours can't be worked out, a link can't be judged, or links past the probe's
// limit weren't read, the page gets ONE inconclusive. It is exported as
// USE_OF_COLOR_CHECKS but is not in CHECKS: its rule lands with its own card, which also sets its cap.

import type { LinkCueFacts, LinkCueStyle, TextCueStyle } from "@ally-ai/shared";
import type { Check, CheckResult } from "../types.ts";
import { contrastRatio, formatRatio, hex, meetsRatio } from "./contrast-math.ts";
import { factsPagesOf, result } from "./util.ts";

/** G183: a link's colour needs 3:1 against the text around it to count as a difference of lightness. */
export const LINK_TEXT_RATIO = 3;
/** Font weights this far apart (400 and 600, 400 and 700) show as a difference in weight. */
export const WEIGHT_STEP = 200;

const lines = (decorations: TextCueStyle["decorations"]) => decorations.join(" and ");

/** What the link shows at rest, besides its colour, that the text around it doesn't. */
export function restingCues(link: Pick<LinkCueFacts, "rest" | "around">): string[] {
  const { rest, around } = link;
  const cues: string[] = [];
  const added = rest.decorations.filter((line) => !around.decorations.includes(line));
  if (added.length > 0) cues.push(`an ${lines(added)}`.replace(/^an (?=[^aeiou])/, "a "));
  cues.push(...boxCues(rest));
  if (Math.abs(rest.fontWeight - around.fontWeight) >= WEIGHT_STEP) cues.push(`weight ${rest.fontWeight} against ${around.fontWeight}`);
  if (rest.fontStyle !== around.fontStyle) cues.push(`${rest.fontStyle} against ${around.fontStyle} text`);
  return cues;
}

/** The link's boxes' own cues that show in a state. */
function boxCues(style: LinkCueStyle): string[] {
  return [
    ...(style.borderBottom ? ["a bottom border"] : []),
    ...(style.background ? ["a background"] : []),
    ...(style.boxShadow ? ["a box shadow"] : []),
    ...(style.outline ? ["an outline"] : []),
    ...(style.generated ? ["generated content"] : []),
  ];
}

/** What changes, besides colour, from the link at rest to the link in `state`. */
export function stateChanges(state: LinkCueStyle, rest: LinkCueStyle): string[] {
  const changes: string[] = [];
  if (lines(state.decorations) !== lines(rest.decorations)) changes.push(state.decorations.length > 0 ? `an ${lines(state.decorations)}`.replace(/^an (?=[^aeiou])/, "a ") : "no decoration line");
  for (const cue of boxCues(state)) if (!boxCues(rest).includes(cue)) changes.push(cue);
  for (const cue of boxCues(rest)) if (!boxCues(state).includes(cue)) changes.push(`no ${cue.replace(/^an? /, "")}`);
  if (Math.abs(state.fontWeight - rest.fontWeight) >= WEIGHT_STEP) changes.push(`weight ${state.fontWeight}`);
  if (state.fontStyle !== rest.fontStyle) changes.push(`${state.fontStyle} text`);
  return changes;
}

type LinkVerdict = { verdict: "pass" } | { verdict: "suspected_failure"; observed: string } | { verdict: "inconclusive" };

/** The verdict on one link inside a sentence. */
export function linkVerdict(link: LinkCueFacts): LinkVerdict {
  if (restingCues(link).length > 0) return { verdict: "pass" };
  if (!link.backgroundKnown || !link.painted || !link.aroundPainted) return { verdict: "inconclusive" };
  const ratio = contrastRatio(link.painted, link.aroundPainted);
  const colours = `${hex(link.painted)} against the ${hex(link.aroundPainted)} of the text around it: ${formatRatio(ratio)}`;
  if (!meetsRatio(ratio, LINK_TEXT_RATIO)) {
    return { verdict: "suspected_failure", observed: `the link inside a sentence shows no cue but its colour, and its colour is ${colours}, under 3:1` };
  }
  const missing = [
    ...(stateChanges(link.hover, link.rest).length === 0 ? ["hovered"] : []),
    ...(stateChanges(link.focus, link.rest).length === 0 ? ["focused"] : []),
  ];
  if (missing.length === 0) return { verdict: "pass" };
  return { verdict: "suspected_failure", observed: `the link inside a sentence shows no cue but its colour (${colours}), and nothing but its colour changes when it is ${missing.join(" or ")}` };
}

/**
 * rule.color.link-in-text v1 (1.4.1): a link inside a sentence shows a cue besides its colour, or its
 * colour has 3:1 against the text around it and a cue shows when it is hovered and when it is focused.
 * A failure is at most suspected: a cue drawn outside the link (an image beside it, a hover style on
 * an ancestor) isn't read.
 */
export const linksByColorOnly: Check = {
  ruleId: "rule.color.link-in-text",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, facts } of factsPagesOf(observations, "linkCues")) {
      let met = 0;
      const unknown: LinkCueFacts[] = [];
      for (const link of facts.links) {
        const judged = linkVerdict(link);
        if (judged.verdict === "pass") met++;
        else if (judged.verdict === "inconclusive") unknown.push(link);
        else {
          out.push(result(this, rule, {
            observation,
            strength: "dom",
            verdict: "suspected_failure",
            observed: judged.observed,
            element: { key: link.key },
            assumptions: ["A cue drawn outside the link, such as an icon beside it or a hover style set on an element around it, isn't read."],
          }));
        }
      }
      if (unknown.length > 0 || facts.linksNotRead > 0 || facts.linksNotJudged > 0) {
        const reasons = [...new Set(unknown.flatMap((link) => link.unknown ?? []))].sort().join(", ");
        const parts = [
          ...(unknown.length > 0 ? [`${unknown.length} link(s) inside a sentence show no cue but colour, and their colours couldn't be worked out from computed styles (${reasons})`] : []),
          ...(facts.linksNotJudged > 0 ? [`${facts.linksNotJudged} link(s) inside a sentence couldn't be judged: no shown text was found around them, or of theirs when hovered or focused`] : []),
          ...(facts.linksNotRead > 0 ? [`${facts.linksNotRead} link(s) that may be inside a sentence, past the probe's limit, weren't read`] : []),
        ];
        out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: parts.join("; ") }));
      }
      if (met > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "pass", observed: `${met} link(s) inside a sentence show a cue besides colour, or 3:1 and a cue on hover and focus` }));
    }
    return out;
  },
};

export const USE_OF_COLOR_CHECKS: Check[] = [linksByColorOnly];
