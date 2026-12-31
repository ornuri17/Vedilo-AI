// The 3.1.2 Language of Parts check over the language facts (decision #194, wave 2 card 4). Exported
// but not in CHECKS: judge() throws for a check whose rule isn't loaded, and the rule file lands with
// its rule card.
//
// Code sees only the language attributes the author wrote, never whether a passage in another language
// is marked at all: that is the later model's question. So a pass means "every language attribute
// below <html> holds a valid tag", never "every part of the page is marked". Each element is judged on
// its own attribute, the one that sets its language: `xml:lang` when it is in the XML namespace (svg,
// math, XHTML), else `lang`.
// - Hidden: no verdict.
// - `lang=""`: no verdict. It says the language is unknown, which HTML allows.
// - Only an `xml:lang` that sets nothing (on an HTML element of an HTML document): inconclusive. The
//   author marked a language that doesn't reach the tree; whether it differs from the one around it is unknown.
// - A value cut or changed by the scrubber, or of spaces only: inconclusive.
// - Not a valid tag (`isValidLanguageTag`, the 3.1.1 check's), or a valid one with whitespace around it,
//   which the browser doesn't take as that language: suspected. With no text in the element,
//   inconclusive: it may still hold content in an attribute (alt, aria-label) that the facts don't read.
// - A valid tag: pass.
// Inconclusives and passes are folded to one result per page, naming how many and the first.

import type { CutText, LanguageAttributeFacts } from "@ally-ai/shared";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { isValidLanguageTag } from "./page.ts";
import { factsPagesOf, ordinal, result } from "./util.ts";

type Judged = { verdict: Exclude<ResultVerdict, "confirmed_failure">; observed: string; assumptions?: string[] } | null;

/** The attribute that sets the element's language, or null when none does. */
function decidingAttribute(element: LanguageAttributeFacts): { name: "lang" | "xml:lang"; value: CutText } | null {
  if (element.xmlLangCounts && element.xmlLang) return { name: "xml:lang", value: element.xmlLang };
  return element.lang ? { name: "lang", value: element.lang } : null;
}

/** One element with a language attribute; `name` is "the 2nd span with a language attribute". */
export function judgeLanguagePart(element: LanguageAttributeFacts, name: string): Judged {
  if (element.hidden) return null;
  const attribute = decidingAttribute(element);
  if (!attribute) {
    return {
      verdict: "inconclusive",
      observed: `${name} has xml:lang="${element.xmlLang?.text ?? ""}" and no lang; on an HTML element of an HTML page xml:lang sets no language, so its text keeps the language around it, which may not be its own`,
    };
  }
  const { name: attributeName, value } = attribute;
  if (value.cut) return { verdict: "inconclusive", observed: `${name}'s ${attributeName} was too long or held text that was masked, so it wasn't read whole` };
  if (value.text === "") return null;
  if (value.text.trim() === "") return { verdict: "inconclusive", observed: `${name} has a ${attributeName} of spaces only, which isn't a language tag and may have been meant as "unknown" (${attributeName}="")` };
  // isValidLanguageTag trims first, but the browser doesn't: `lang=" fr "` doesn't match :lang(fr).
  const padded = value.text !== value.text.trim();
  if (!padded && isValidLanguageTag(value.text)) return { verdict: "pass", observed: `${name} has ${attributeName}="${value.text}", a valid language tag` };
  const invalid = padded ? "which has whitespace around it and isn't taken as a language tag" : "which isn't a valid language tag";
  if (element.textLength === 0) {
    return { verdict: "inconclusive", observed: `${name} has ${attributeName}="${value.text}", ${invalid}, but no text; content it holds in an attribute (alt, aria-label) isn't read` };
  }
  return {
    verdict: "suspected_failure",
    observed: `${name} has ${attributeName}="${value.text}", ${invalid}, so a screen reader can't tell the language of its ${element.textLength} characters of text`,
    assumptions: ["a tag the platform's language data doesn't know yet (a newly registered language) would be reported too"],
  };
}

/** rule.language.parts v1 (3.1.2): every language attribute below <html> holds a valid language tag. */
export const languageParts: Check = {
  ruleId: "rule.language.parts",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, facts } of factsPagesOf(observations, "languages")) {
      const counts: Record<string, number> = {};
      const open: string[] = [];
      const met: string[] = [];
      for (const element of facts.languages) {
        counts[element.tag] = (counts[element.tag] ?? 0) + 1;
        const judged = judgeLanguagePart(element, `the ${ordinal(counts[element.tag]!)} ${element.tag} with a language attribute`);
        if (!judged) continue;
        if (judged.verdict === "inconclusive") open.push(judged.observed);
        else if (judged.verdict === "pass") met.push(judged.observed);
        else out.push(result(this, rule, { observation, strength: "dom", verdict: judged.verdict, observed: judged.observed, assumptions: judged.assumptions ?? [], ...(element.key ? { element: { key: element.key } } : {}) }));
      }
      const unsettled = [
        ...(open.length > 0 ? [open.length === 1 ? open[0]! : `${open.length} language attributes need a person; the first, ${open[0]!}`] : []),
        ...(facts.languagesNotRead > 0 ? [`${facts.languagesNotRead} element(s) with a language attribute past the probe's limit weren't read`] : []),
      ];
      if (unsettled.length > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: unsettled.join("; ") }));
      if (met.length > 0) {
        const which = met.length === 1 ? met[0]! : `${met.length} language attributes hold valid tags; the first, ${met[0]!}`;
        out.push(result(this, rule, { observation, strength: "dom", verdict: "pass", observed: `${which}. Whether every passage in another language is marked isn't checked here` }));
      }
    }
    return out;
  },
};

export const LANGUAGE_CHECKS: Check[] = [languageParts];
