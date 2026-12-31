// The 3.1.2 check (decision #194) on language facts built here: each condition and each inconclusive
// edge. The rule isn't in kb/rules yet, so it is defined here, and the check isn't in CHECKS.

import { describe, expect, it } from "vitest";
import type { LanguageAttributeFacts, LanguagesFacts, Observation, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/checks/index.ts";
import { judgeLanguagePart, LANGUAGE_CHECKS, languageParts } from "../src/checks/language-parts.ts";

const RULE: Rule = {
  id: languageParts.ruleId, version: 1, wcag: ["3.1.2"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["a language attribute holds no valid tag"], pass: ["every language attribute holds a valid tag"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const value = (text: string, cut = false) => ({ text, cut });
const element = (fields: Partial<LanguageAttributeFacts> = {}): LanguageAttributeFacts => ({
  key: "k1", keyIsAncestor: false, tag: "p", lang: null, xmlLang: null, xmlLangCounts: false, textLength: 12, hidden: false, ...fields,
});

const observationWith = (languages: LanguagesFacts, url = "https://languages.test/"): Observation =>
  ({ browser: { after: { url, nodes: {}, order: [] }, probes: [], evidence: [], facts: { languages } } }) as unknown as Observation;

const verdictOf = (fields: Partial<LanguageAttributeFacts>) => judgeLanguagePart(element(fields), "the element")?.verdict ?? null;

describe("judgeLanguagePart (3.1.2)", () => {
  it.each<[string, Partial<LanguageAttributeFacts>, string | null]>([
    ["lang=\"xx-invalid-tag\" on a paragraph", { lang: value("xx-invalid-tag") }, "suspected_failure"],
    ["lang=\"english\"", { lang: value("english") }, "suspected_failure"],
    ["lang=\"en_US\"", { lang: value("en_US") }, "suspected_failure"],
    ["an invalid xml:lang in the XML namespace (svg)", { tag: "text", xmlLang: value("xx"), xmlLangCounts: true }, "suspected_failure"],
    // xml:lang in the XML namespace comes before lang, so the valid lang beside it doesn't help.
    ["an invalid counting xml:lang beside a valid lang", { tag: "text", lang: value("fr"), xmlLang: value("xx"), xmlLangCounts: true }, "suspected_failure"],
    // The browser doesn't trim: lang=" fr " doesn't match :lang(fr). Every kind of whitespace, either side.
    ["lang=\" fr \"", { lang: value(" fr ") }, "suspected_failure"],
    ["lang=\"fr\\n\"", { lang: value("fr\n") }, "suspected_failure"],
    ["lang=\"\\tfr\"", { lang: value("\tfr") }, "suspected_failure"],
    ["lang=\"en-GB \\r\\n\"", { lang: value("en-GB \r\n") }, "suspected_failure"],
    ["a counting xml:lang=\" it\"", { tag: "text", xmlLang: value(" it"), xmlLangCounts: true }, "suspected_failure"],
    ["lang=\"fr\"", { lang: value("fr") }, "pass"],
    ["lang=\"FR\"", { lang: value("FR") }, "pass"],
    ["lang=\"zh-Hant-TW\"", { lang: value("zh-Hant-TW") }, "pass"],
    ["a valid xml:lang in the XML namespace", { tag: "text", xmlLang: value("it"), xmlLangCounts: true }, "pass"],
    ["a valid counting xml:lang beside an invalid lang", { tag: "text", lang: value("xx"), xmlLang: value("it"), xmlLangCounts: true }, "pass"],
    // On an HTML element xml:lang sets nothing, so only lang is judged.
    ["a valid lang beside an invalid xml:lang that sets nothing", { lang: value("fr"), xmlLang: value("xx") }, "pass"],
    ["lang=\"\"", { lang: value("") }, null],
    ["an invalid lang on a hidden element", { lang: value("xx-invalid-tag"), hidden: true }, null],
  ])("%s: %s", (_, fields, expected) => {
    expect(verdictOf(fields)).toBe(expected);
  });

  it.each<[string, Partial<LanguageAttributeFacts>]>([
    ["only an xml:lang that sets nothing", { xmlLang: value("es") }],
    ["only an invalid xml:lang that sets nothing", { xmlLang: value("xx") }],
    ["a lang cut at its limit", { lang: value("x".repeat(80), true) }],
    ["a lang the scrubber changed", { lang: value("[email]", true) }],
    ["a lang of spaces only", { lang: value("  ") }],
    ["an invalid lang on an element with no text", { lang: value("xx-invalid-tag"), textLength: 0 }],
    ["a padded lang on an element with no text", { lang: value(" fr "), textLength: 0 }],
  ])("is inconclusive for %s", (_, fields) => {
    expect(verdictOf(fields)).toBe("inconclusive");
  });

  it("names the value and the length of the text in a suspected failure", () => {
    expect(judgeLanguagePart(element({ lang: value("xx-invalid-tag"), textLength: 31 }), "the 1st p with a language attribute")?.observed).toBe(
      "the 1st p with a language attribute has lang=\"xx-invalid-tag\", which isn't a valid language tag, so a screen reader can't tell the language of its 31 characters of text",
    );
    expect(judgeLanguagePart(element({ lang: value(" fr "), textLength: 5 }), "the 1st p with a language attribute")?.observed).toBe(
      "the 1st p with a language attribute has lang=\" fr \", which has whitespace around it and isn't taken as a language tag, so a screen reader can't tell the language of its 5 characters of text",
    );
  });
});

describe("languageParts over a page", () => {
  it("reports each invalid tag with its key, and folds inconclusives and passes to one each", () => {
    const facts: LanguagesFacts = {
      languages: [
        element({ key: "k1", lang: value("xx-invalid-tag") }),
        element({ key: "k2", tag: "span", keyIsAncestor: true, lang: value("fr") }),
        element({ key: "k3", tag: "span", lang: value("de") }),
        element({ key: "k4", lang: value("") }),
        element({ key: "k5", tag: "b", xmlLang: value("es") }),
        element({ key: undefined, tag: "span", lang: value("english") }),
      ],
      languagesNotRead: 0,
    };
    const results = languageParts.run([observationWith(facts)], RULE);
    expect(results.map((entry) => [entry.verdict, entry.element?.key ?? null])).toEqual([
      ["suspected_failure", "k1"],
      ["suspected_failure", null],
      ["inconclusive", null],
      ["pass", null],
    ]);
    expect(results[1]!.observed).toContain("the 3rd span with a language attribute has lang=\"english\"");
    expect(results[2]!.observed).toContain("the 1st b with a language attribute has xml:lang=\"es\" and no lang");
    expect(results[3]!.observed).toBe("2 language attributes hold valid tags; the first, the 1st span with a language attribute has lang=\"fr\", a valid language tag. Whether every passage in another language is marked isn't checked here");
    for (const entry of results) expect(entry.ruleId).toBe("rule.language.parts");
  });

  it("gives nothing for a page with no language attribute below <html>, or only lang=\"\"", () => {
    expect(languageParts.run([observationWith({ languages: [], languagesNotRead: 0 })], RULE)).toEqual([]);
    expect(languageParts.run([observationWith({ languages: [element({ lang: value("") })], languagesNotRead: 0 })], RULE)).toEqual([]);
  });

  it("is inconclusive for elements past the reader's limit, beside the pass for those read", () => {
    const results = languageParts.run([observationWith({ languages: [element({ lang: value("fr") })], languagesNotRead: 3 })], RULE);
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive", "pass"]);
    expect(results[0]!.observed).toBe("3 element(s) with a language attribute past the probe's limit weren't read");
  });

  it("judges each page once, and skips observations with no language facts", () => {
    const facts: LanguagesFacts = { languages: [element({ lang: value("xx-invalid-tag") })], languagesNotRead: 0 };
    const none = { browser: { after: { url: "https://languages.test/b", nodes: {}, order: [] }, probes: [], evidence: [], facts: {} } } as unknown as Observation;
    expect(languageParts.run([observationWith(facts), observationWith(facts), none], RULE)).toHaveLength(1);
    expect(languageParts.run([observationWith(facts), observationWith(facts, "https://languages.test/other")], RULE)).toHaveLength(2);
  });
});

describe("registration", () => {
  it("is exported but not in CHECKS until its rule card", () => {
    expect(LANGUAGE_CHECKS).toEqual([languageParts]);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain(languageParts.ruleId);
  });
});
