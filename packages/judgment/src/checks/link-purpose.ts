// The check for rule.links.purpose-in-context v1 (2.4.4 Link Purpose (In Context)), over the link
// context facts (decision #192, wave 2 card 2). It is exported but not in CHECKS: judge() throws for a
// check whose rule isn't loaded, and the rule file lands in its own card, which also sets the final
// verdicts (wave 2 is capped at Suspected).
//
// It judges what code can settle: links that share a name (compared as a screen reader says them:
// case and spacing aside) but go to different places, with nothing in their programmatically
// determined context to tell them apart. That context is what WCAG lists (the sentence, the
// paragraph or list item, the table cell and its header cells), with the heading before the link
// (technique H80) and its description (ARIA1). For each link of a name that doesn't always go to the
// same place:
//
// - another link of that name goes to another page and their context is the same: suspected, since
//   the criterion excepts a purpose that is ambiguous to users in general, and code can't see that;
// - no such link, but one whose target is unknown (`javascript:`, no href), that differs only in its
//   query or fragment, or whose context couldn't be read or compared in full: inconclusive;
// - every other link of that name that may go elsewhere is told apart by its context: pass.
//
// A link with no name is left to rule.controls.accessible-name, and a link whose name is the only one
// of its kind gets no verdict: whether a name says the link's purpose is the later model pass's question.

import type { LinkContext, LinkContextEntry, Observation, Rule } from "@ally-ai/shared";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { factsPagesOf, normalize, ordinal, result } from "./util.ts";

/** Whether two links go to the same place: unknown when either target is, or when they differ only in the query or fragment. */
export type TargetRelation = "same" | "different" | "unknown";
/** Whether the context of two links tells them apart: unknown when either wasn't read, or what would tell them apart was cut. */
export type ContextRelation = "apart" | "alike" | "unknown";

export function targetRelation(a: LinkContextEntry, b: LinkContextEntry): TargetRelation {
  if (!a.goesTo || !b.goesTo) return "unknown";
  if (a.goesTo.exact === b.goesTo.exact) return "same";
  return a.goesTo.place === b.goesTo.place ? "unknown" : "different";
}

const headersKey = (context: LinkContext) => context.headers.map(normalize).join("\u0000");

export function contextRelation(a: LinkContextEntry, b: LinkContextEntry): ContextRelation {
  const [x, y] = [a.context, b.context];
  if (!x || !y) return "unknown";
  if (normalize(x.heading) !== normalize(y.heading) || normalize(x.description) !== normalize(y.description) || headersKey(x) !== headersKey(y)) return "apart";
  // In one block, only the sentence can tell them apart; in two, the blocks' texts.
  const part = x.block.id === y.block.id ? "sentence" : "block";
  if (normalize(x[part].text) !== normalize(y[part].text)) return "apart";
  return x[part].cut || y[part].cut ? "unknown" : "alike";
}

const quoted = (text: string) => (text === "" ? "none" : `"${text}"`);

/** The context two links share, in words. */
function sharedContext(context: LinkContext | undefined): string {
  if (!context) return "";
  const headers = context.headers.length === 0 ? "no table headers" : `table headers ${context.headers.map((header) => `"${header}"`).join(", ")}`;
  return `sentence ${quoted(context.sentence.text)}, ${headers}, heading before them ${quoted(context.heading)}, description ${quoted(context.description)}`;
}

/** Why a pair is unknown, in words. */
function unknownWhy(link: LinkContextEntry, other: LinkContextEntry, target: TargetRelation, context: ContextRelation): string {
  if (context === "unknown") return !link.context || !other.context ? "the context of one of them couldn't be read" : "the text that might tell them apart was cut at the reader's limit";
  if (!link.goesTo || !other.goesTo) return "the target of one of them is unknown (no href, or a scheme such as javascript:), so whether they go to the same place is unknown";
  if (target === "unknown") return "their targets differ only in the query or the fragment, which may or may not change what the link leads to";
  return "";
}

const VERDICT_ORDER: ResultVerdict[] = ["suspected_failure", "inconclusive", "pass"];

/** rule.links.purpose-in-context v1 (2.4.4): links with the same name that go to different places are told apart by their context. */
export const linkPurpose: Check = {
  ruleId: "rule.links.purpose-in-context",
  ruleVersion: 1,
  emits: ["suspected_failure", "inconclusive", "pass"],
  run(observations, rule) {
    return factsPagesOf(observations, "linkContext").flatMap(({ observation, facts }) => judgePage(this, rule, observation, facts.links, facts.linksNotRead));
  },
};

function judgePage(check: Check, rule: Rule, observation: Observation, links: LinkContextEntry[], linksNotRead: number): CheckResult[] {
  const groups = new Map<string, LinkContextEntry[]>();
  for (const link of links) {
    const name = normalize(link.name);
    if (name === "") continue;
    groups.set(name, [...(groups.get(name) ?? []), link]);
  }
  const out: CheckResult[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((link, index) => {
      const label = `the ${ordinal(index + 1)} link "${link.name}"`;
      // Each other link of the name, with how its target and context compare; those that go to the same place have nothing to tell apart.
      const rivals = group.flatMap((other, at) => {
        if (other === link) return [];
        const target = targetRelation(link, other);
        return target === "same" ? [] : [{ other, at, target, context: contextRelation(link, other) }];
      });
      if (rivals.length === 0) return;
      const judged = rivals.map((rival) => ({
        ...rival,
        verdict: (rival.context === "apart" ? "pass" : rival.target === "different" && rival.context === "alike" ? "suspected_failure" : "inconclusive") as ResultVerdict,
      }));
      const worst = VERDICT_ORDER.find((verdict) => judged.some((rival) => rival.verdict === verdict))!;
      const rival = judged.find((entry) => entry.verdict === worst)!;
      const others = judged.filter((entry) => entry.verdict === worst).length - 1;
      const more = others > 0 ? ` (and ${others} more)` : "";
      const element = observation.browser.after.nodes[link.key] ? { element: { key: link.key } } : {};
      const base = { observation, strength: "dom" as const, ...element };
      const otherLabel = `the ${ordinal(rival.at + 1)} link of that name${more}`;
      if (worst === "suspected_failure") {
        out.push(result(check, rule, {
          ...base,
          verdict: worst,
          observed: `${label} goes to another page than ${otherLabel}, and nothing in their context tells them apart: the same ${sharedContext(link.context)}`,
          assumptions: [
            "the criterion excepts a link whose purpose would be ambiguous to users in general, which code can't tell",
            "context a person sees but the reader doesn't (an image, the layout, a frame or a shadow root) isn't seen",
          ],
        }));
      } else if (worst === "inconclusive") {
        out.push(result(check, rule, { ...base, verdict: worst, observed: `${label} shares its name with ${otherLabel}, and ${unknownWhy(link, rival.other, rival.target, rival.context)}` }));
      } else {
        const unread = linksNotRead > 0 ? [`${linksNotRead} links past the reader's limit or in a frame weren't compared`] : [];
        out.push(result(check, rule, { ...base, verdict: worst, observed: `${label} shares its name with ${judged.length} link(s) that may go elsewhere, and its context tells it apart from each`, assumptions: unread }));
      }
    });
  }
  return out;
}

export const LINK_PURPOSE_CHECKS: Check[] = [linkPurpose];
