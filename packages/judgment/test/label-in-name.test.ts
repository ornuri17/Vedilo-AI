// The 2.5.3 check (decision #95) on hand-built control facts. The unit tests judge with a rule defined
// here, so a later rule version doesn't move them; the registration test reads kb/rules (#201).

import { describe, expect, it } from "vitest";
import type { ControlFacts, Observation, Rule, VisibleLabelFacts } from "@vedilo/shared";
import { CHECKS, judge } from "../src/index.ts";
import { LABEL_CHECKS, labelInName, labelWords, nameContains } from "../src/checks/label-in-name.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.controls.label-in-name", version: 1, wcag: ["2.5.3"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { confirmed_failure: ["the name lacks the label's text"], pass: ["the name contains the label's text"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the label can't be read in full"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const label = (text: string, overrides: Partial<VisibleLabelFacts> = {}): VisibleLabelFacts => ({ from: "contents", text, cut: false, hidden: false, clipped: false, image: false, generated: false, ...overrides });

type Spec = { key: string; name: string; role?: string; label?: VisibleLabelFacts; shown?: boolean };
function observe(specs: Spec[], controlsNotRead = 0): Observation {
  const after = fakeSnapshot(specs.map(({ key, name, role = "button" }) => ({ key, role, name })));
  const observation = fakeObservation({ scenario: "initial-state", after });
  const controls = specs.map(({ key, role = "button", label: shownLabel, shown = true }): ControlFacts => ({ key, role, shown, inline: false, sizedBy: "author", pseudoHitArea: false, ...(shownLabel ? { label: shownLabel } : {}) }));
  observation.browser.facts = { page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 }, controls: { controls, controlsNotRead } };
  return observation;
}
const run = (...observations: Observation[]) => labelInName.run(observations, RULE);
const verdicts = (...observations: Observation[]) => run(...observations).map((entry) => entry.verdict);

describe("2.5.3 text matching", () => {
  it("folds case, punctuation, symbols and compatibility forms, and matches whole words in order", () => {
    expect(labelWords("  Next…  ")).toBe("next");
    expect(labelWords("Sign-up — now!")).toBe("sign up now");
    expect(labelWords("ＳＵＢＭＩＴ")).toBe("submit");
    expect(nameContains("Submit your order", "Submit")).toBe(true);
    expect(nameContains("Search the site", "search")).toBe(true);
    expect(nameContains("Next page", "Next…")).toBe(true);
    expect(nameContains("Good", "Go")).toBe(false);
    expect(nameContains("Order submit", "Submit order")).toBe(false);
    expect(nameContains("Submit orders", "Submit order")).toBe(false);
  });
});

describe("rule.controls.label-in-name (2.5.3)", () => {
  it('reports a control named "Go" whose visible label is "Submit order", and passes one whose name contains it', () => {
    const results = run(observe([{ key: "go", name: "Go", label: label("Submit order") }, { key: "ok", name: "Submit order now", label: label("Submit order") }]));
    expect(results.map((entry) => [entry.verdict, entry.element?.key])).toEqual([["confirmed_failure", "go"], ["pass", undefined]]);
    expect(results[0]!.observed).toBe('the button\'s name "Go" doesn\'t contain the text it shows, "Submit order"');
    expect(results[1]!.observed).toBe("1 control(s) have a name that contains the text of their visible label");
  });

  it("reads a field's label element", () => {
    const [result] = run(observe([{ key: "email", role: "textbox", name: "Mail", label: label("Email address", { from: "label" }) }]));
    expect(result!.observed).toBe('the textbox\'s name "Mail" doesn\'t contain the text its label element shows, "Email address"');
  });

  it("gives one inconclusive per page for hidden, clipped, image, generated, cut or one-character labels, never a pass or a failure", () => {
    const observation = observe([
      { key: "hidden", name: "Go", label: label("", { hidden: true }) },
      { key: "clipped", name: "Go", label: label("Submit your order now", { clipped: true }) },
      { key: "image", name: "Go", label: label("", { image: true }) },
      { key: "image-and-text", name: "Go", label: label("Order", { image: true }) },
      { key: "generated", name: "Go", label: label("Order", { generated: true }) },
      { key: "generated-only", name: "Go", label: label("", { generated: true }) },
      { key: "cut", name: "Read the long label", label: label("Read the long label", { cut: true }) },
      { key: "symbol", name: "Close", label: label("X") },
    ]);
    const results = run(observation);
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive"]);
    expect(results[0]!.observed).toBe('8 control(s) have a label whose text can\'t be read in full; the first, button "Go": its label text is hidden');
    expect(results[0]!.element).toBeUndefined();
  });

  it("judges the visible text when only part of the label is hidden", () => {
    // "Docs" shows, " (opens in a new tab)" is for screen readers only.
    expect(verdicts(observe([{ key: "a", name: "Documentation, opens in a new tab", label: label("Docs", { hidden: true }) }]))).toEqual(["confirmed_failure"]);
    expect(verdicts(observe([{ key: "a", name: "Read more about pricing", label: label("Read more", { hidden: true }) }]))).toEqual(["pass"]);
  });

  it("passes a clipped, image or generated label whose shown text the name contains", () => {
    expect(verdicts(observe([{ key: "a", name: "Submit", label: label("Submit", { clipped: true, image: true, generated: true }) }]))).toEqual(["pass"]);
  });

  it("gives an icon-only control no confirmed verdict, and judges an icon and text on the text alone (#294)", () => {
    // The probe leaves an icon font's word ("more_vert", "menu", "shopping_cart") out of the text.
    const iconOnly = observe([
      { key: "menu", name: "Open menu", label: label("", { icon: true }) },
      { key: "nav", name: "Toggle navigation", label: label("", { icon: true }) },
      { key: "cart", role: "link", name: "Cart, 3 items", label: label("", { icon: true }) },
    ]);
    const results = run(iconOnly);
    expect(results.map((entry) => entry.verdict)).toEqual(["inconclusive"]);
    expect(results[0]!.observed).toBe('3 control(s) have a label whose text can\'t be read in full; the first, button "Open menu": its label is an icon-font glyph, which may be a picture of text');
    expect(verdicts(observe([{ key: "delete", name: "Delete file", label: label("Delete", { icon: true, textWithIcons: "delete Delete" }) }]))).toEqual(["pass"]);
    // A real mismatch next to an icon still fails: the name holds neither "Delete" nor "delete Delete".
    const [mismatch] = run(observe([{ key: "delete", name: "Remove file", label: label("Delete", { icon: true, textWithIcons: "delete Delete" }) }]));
    expect([mismatch!.verdict, mismatch!.observed]).toEqual(["confirmed_failure", 'the button\'s name "Remove file" doesn\'t contain the text it shows, "Delete"']);
    // Facts with the flag but no text with the icon in place can't confirm a mismatch.
    expect(verdicts(observe([{ key: "delete", name: "Remove file", label: label("Delete", { icon: true }) }]))).toEqual(["inconclusive"]);
    // Facts read before the flag existed have no `icon`: they judge as before.
    expect(verdicts(observe([{ key: "go", name: "Join", label: label("Subscribe") }]))).toEqual(["confirmed_failure"]);
  });

  it("never confirms a failure that a word misread as an icon makes, wherever the word is (#294)", () => {
    // [name, text without the icon's word, text with it in place, verdict]
    const cases: [string, string, string, string[]][] = [
      // A real word read as an icon between two others: the name holds the text with it in place.
      ["हिंदी में खोज", "हिंदी खोज", "हिंदी में खोज", ["inconclusive"]],
      ["আমি কি করব", "আমি করব", "আমি কি করব", ["inconclusive"]],
      ["أنا لا أوافق", "أنا أوافق", "أنا لا أوافق", ["inconclusive"]],
      ["Buy the PDF guide", "Buy the guide", "Buy the PDF guide", ["inconclusive"]],
      // ... first or last: the name holds the rest as whole words, so it passes as main did.
      ["PDF guide", "guide", "PDF guide", ["pass"]],
      ["Buy the PDF", "Buy the", "Buy the PDF", ["pass"]],
      // An icon and text, the name holds neither: a failure, wherever the icon is.
      ["Remove file", "Delete now", "Delete delete now", ["confirmed_failure"]],
      ["Remove file", "Delete now", "delete Delete now", ["confirmed_failure"]],
      ["Remove file", "Delete now", "Delete now delete", ["confirmed_failure"]],
      // The text with the icon in place cut to nothing (one word past the limit) can't settle it.
      ["Remove file", "Delete now", "", ["inconclusive"]],
    ];
    for (const [name, text, textWithIcons, expected] of cases) {
      expect(verdicts(observe([{ key: "c", name, label: label(text, { icon: true, textWithIcons }) }])), `${name} / ${text}`).toEqual(expected);
    }
  });

  it("gives no verdict where there is no text label, nothing shown, or a control not shown", () => {
    expect(verdicts(observe([{ key: "icon", name: "Search", label: label("") }, { key: "arrow", name: "Next", label: label("→") }]))).toEqual([]);
    expect(verdicts(observe([{ key: "none", name: "Menu" }, { key: "off", name: "Go", label: label("Submit order"), shown: false }]))).toEqual([]);
  });

  it("compares the name scrubbed, as the label is", () => {
    expect(verdicts(observe([{ key: "mail", name: "Write to help@example.com", label: label("Write to [email]") }]))).toEqual(["pass"]);
  });

  it("judges each page once, and names the controls not read", () => {
    const first = observe([{ key: "go", name: "Go", label: label("Submit order") }]);
    const again = observe([{ key: "go", name: "Go", label: label("Submit order") }]);
    expect(verdicts(first, again)).toEqual(["confirmed_failure"]);
    expect(run(observe([], 3)).map((entry) => entry.observed)).toEqual(["3 control(s) past the probe's limit weren't read"]);
  });
});

describe("LABEL_CHECKS", () => {
  it("holds the check, in CHECKS, with its rule in kb/rules for 2.5.3 (#201)", () => {
    expect(LABEL_CHECKS).toEqual([labelInName]);
    expect(CHECKS).toContain(labelInName);
    expect(rules.latest(labelInName.ruleId)).toMatchObject({ version: 1, wcag: ["2.5.3"] });
    expect(labelInName.usesModel).toBeUndefined();
    const judged = judge({ runId: "run_labels", observations: [observe([{ key: "b", name: "Read the legal agreement", label: label("Terms of Service") }])], checks: LABEL_CHECKS, rules, severity });
    expect(judged.findings.map((finding) => [finding.rule.id, finding.verdict, finding.wcag])).toEqual([["rule.controls.label-in-name", "confirmed_failure", ["2.5.3"]]]);
  });
});
