// The page checks (decision #93) on hand-built view facts and views. The unit tests judge with rules
// defined here, so a later rule version doesn't move them; the registration test reads kb/rules (#201).

import { describe, expect, it } from "vitest";
import type { A11ySnapshot, MediaFacts, Observation, PageFacts, Rule } from "@vedilo/shared";
import { CHECKS, judge } from "../src/index.ts";
import { audioControl, bypassBlocks, isValidLanguageTag, LINK_BLOCK, PAGE_CHECKS, pageLanguage, pageTitle } from "../src/checks/page.ts";
import type { Check } from "../src/types.ts";
import { fakeObservation, fakeSnapshot, rules, severity } from "./fakes.ts";

const rule = (id: string, wcag: string, failure: "suspected_failure" | "confirmed_failure"): Rule => ({
  id, version: 1, wcag: [wcag], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { [failure]: ["the facts show the defect"], pass: ["the facts show it is met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["a condition couldn't be read"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const RULES = [
  rule("rule.page.title", "2.4.2", "confirmed_failure"),
  rule("rule.page.language", "3.1.1", "confirmed_failure"),
  rule("rule.media.audio-control", "1.4.2", "confirmed_failure"),
  rule("rule.page.bypass-blocks", "2.4.1", "suspected_failure"),
];
const ruleOf = (check: Check) => RULES.find((candidate) => candidate.id === check.ruleId)!;

const PAGE: PageFacts = { title: "Create your account", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: 0 };
const MAIN = fakeSnapshot([{ key: "main", role: "main", name: "" }, { key: "p", role: "StaticText", name: "Welcome", parent: "main" }]);

function observe(page: Partial<PageFacts>, after: A11ySnapshot = MAIN): Observation {
  const observation = fakeObservation({ scenario: "initial-state", after });
  observation.browser.facts = { page: { ...PAGE, ...page } };
  return observation;
}
const run = (check: Check, ...observations: Observation[]) => check.run(observations, ruleOf(check));
const verdicts = (check: Check, ...observations: Observation[]) => run(check, ...observations).map((entry) => entry.verdict);
const observed = (check: Check, observation: Observation) => run(check, observation).map((entry) => entry.observed);

describe("rule.page.title (2.4.2)", () => {
  it("confirms a missing or empty title, and passes a title", () => {
    expect(verdicts(pageTitle, observe({ title: "", hasTitleElement: false }))).toEqual(["confirmed_failure"]);
    expect(observed(pageTitle, observe({ title: "", hasTitleElement: false }))).toEqual(["the page has no <title> element"]);
    expect(observed(pageTitle, observe({ title: "", hasTitleElement: true }))).toEqual(["the page's <title> element is empty"]);
    expect(verdicts(pageTitle, observe({}))).toEqual(["pass"]);
  });

  it("judges nothing without facts, and each page once per run", () => {
    expect(verdicts(pageTitle, fakeObservation({ scenario: "initial-state", after: MAIN }))).toEqual([]);
    expect(verdicts(pageTitle, observe({}), observe({ title: "" }))).toEqual(["pass"]);
  });
});

describe("rule.page.language (3.1.1)", () => {
  it("tells valid language tags from invalid ones with Intl alone", () => {
    for (const tag of ["en", "en-US", "EN-us", "he", "zh-Hant-TW", "fr-CA", "ar-001", " en "]) expect(isValidLanguageTag(tag), tag).toBe(true);
    for (const tag of ["", "english", "xx", "zz-ZZ", "en_US", "und", "x-klingon", "12"]) expect(isValidLanguageTag(tag), tag).toBe(false);
  });

  it("confirms a missing, empty or invalid lang, and passes a valid one", () => {
    expect(verdicts(pageLanguage, observe({ lang: null }))).toEqual(["confirmed_failure"]);
    expect(verdicts(pageLanguage, observe({ lang: "  " }))).toEqual(["confirmed_failure"]);
    expect(verdicts(pageLanguage, observe({ lang: "english" }))).toEqual(["confirmed_failure"]);
    expect(verdicts(pageLanguage, observe({ lang: "en-GB" }))).toEqual(["pass"]);
  });

  it("doesn't take xml:lang for lang on an HTML page, and says so", () => {
    expect(verdicts(pageLanguage, observe({ lang: null, xmlLang: "en" }))).toEqual(["confirmed_failure"]);
    expect(observed(pageLanguage, observe({ lang: null, xmlLang: "en" }))[0]).toMatch(/xml:lang="en"/);
  });
});

describe("rule.media.audio-control (1.4.2)", () => {
  const later = (over: Partial<NonNullable<MediaFacts["later"]>> = {}): NonNullable<MediaFacts["later"]> => ({ paused: false, muted: false, volume: 1, currentTime: 3.2, ended: false, played: 3.2, ...over });
  const media = (over: Partial<MediaFacts> = {}): MediaFacts => ({
    tag: "audio", autoplay: true, paused: false, muted: false, volume: 1, loop: false, duration: 10, stream: false, controls: false,
    currentTime: 0.2, ended: false, readyState: 4, played: 0.2, later: later(), ...over,
  });
  const judged = (over: Partial<MediaFacts>, after?: A11ySnapshot) => verdicts(audioControl, observe({ media: [media(over)] }, after));

  it("confirms sound that lasts more than 3 s, or loops, with no control", () => {
    expect(judged({})).toEqual(["confirmed_failure"]);
    expect(judged({ loop: true, duration: 2, later: later({ paused: true, currentTime: 0, played: 2 }) })).toEqual(["confirmed_failure"]);
    expect(judged({ stream: true, duration: null })).toEqual(["confirmed_failure"]);
  });

  it("counts the time played before the first read, not only the 3 s after it", () => {
    // A 5 s clip read at 2.5 s that ends before the second read: 5 s of sound in all.
    expect(judged({ duration: 5, currentTime: 2.45, played: 2.45, later: later({ paused: true, ended: true, currentTime: 5, played: 5 }) })).toEqual(["confirmed_failure"]);
    // A 10 s clip read at 8 s, ending while it is read: the total alone is over 3 s.
    expect(judged({ currentTime: 7.95, played: 7.95, later: later({ paused: true, ended: true, currentTime: 10, played: 10 }) })).toEqual(["confirmed_failure"]);
    expect(judged({ currentTime: 7.95, played: 7.95, later: undefined })).toEqual(["confirmed_failure"]);
    // Already ended when read: it played 10 s with sound and no control.
    expect(judged({ paused: true, ended: true, currentTime: 10, played: 10, later: undefined })).toEqual(["confirmed_failure"]);
    expect(judged({ paused: true, currentTime: 6, played: 6, later: undefined })).toEqual(["confirmed_failure"]);
    expect(observed(audioControl, observe({ media: [media({ paused: true, ended: true, currentTime: 10, played: 10, later: undefined })] }))[0]).toMatch(/10\.0 s/);
  });

  it("counts what was played, not where the playhead is", () => {
    // Started at 8 s (a seek or #t=8) and played 1.5 s to its end: a short sound.
    expect(judged({ paused: true, ended: true, currentTime: 10, played: 1.5, later: undefined })).toEqual(["pass"]);
  });

  it("passes the same sound with the browser's controls, and sound that stops with 3 s or less played", () => {
    expect(judged({ controls: true })).toEqual(["pass"]);
    expect(judged({ paused: true, ended: true, currentTime: 10, played: 10, later: undefined, controls: true })).toEqual(["pass"]);
    expect(judged({ duration: 2, later: later({ paused: true, ended: true, currentTime: 2, played: 2 }) })).toEqual(["pass"]);
    expect(judged({ paused: true, ended: true, currentTime: 2, played: 2, duration: 2, later: undefined })).toEqual(["pass"]);
    expect(judged({ later: later({ muted: true, currentTime: 2.8, played: 2.8 }) })).toEqual(["pass"]);
  });

  it("passes muted autoplay, and judges nothing for media that doesn't play on its own", () => {
    expect(judged({ muted: true, later: undefined })).toEqual(["pass"]);
    expect(judged({ volume: 0, paused: true, currentTime: 0, played: 0, later: undefined })).toEqual(["pass"]);
    expect(judged({ autoplay: false, paused: true, currentTime: 0, played: 0, later: undefined })).toEqual([]);
    expect(verdicts(audioControl, observe({ media: [] }))).toEqual([]);
  });

  it("is inconclusive, never a pass, when autoplay was blocked or hadn't loaded, or couldn't be read again", () => {
    expect(judged({ paused: true, currentTime: 0, played: 0, later: undefined })).toEqual(["inconclusive"]);
    expect(judged({ paused: true, currentTime: 0, played: 0, readyState: 1, later: undefined })).toEqual(["inconclusive"]);
    expect(judged({ paused: true, ended: true, currentTime: 10, played: 0, later: undefined })).toEqual(["inconclusive"]);
    expect(judged({ later: undefined })).toEqual(["inconclusive"]);
  });

  it("is inconclusive when the sound was muted between the reads with more than 3 s played, or its time stood still", () => {
    expect(judged({ later: later({ muted: true }) })).toEqual(["inconclusive"]);
    expect(judged({ later: later({ currentTime: 0.2, played: 0.2 }) })).toEqual(["inconclusive"]);
  });

  it("is inconclusive, never a pass, for a looping autoplay that had stopped: played holds a loop's timeline once", () => {
    // A 1 s loop the page paused at 6 s: played is 1 s, though its sound lasted 6 s.
    expect(judged({ loop: true, duration: 1, paused: true, currentTime: 0.4, played: 1, later: undefined })).toEqual(["inconclusive"]);
    expect(judged({ loop: true, duration: 1, paused: true, currentTime: 0.4, played: 1, later: undefined, controls: true })).toEqual(["inconclusive"]);
    // A loop whose timeline alone is over 3 s did last.
    expect(judged({ loop: true, duration: 5, paused: true, currentTime: 4, played: 4, later: undefined })).toEqual(["confirmed_failure"]);
  });

  it("is inconclusive when the page has its own control that may pause the sound", () => {
    const withButton = fakeSnapshot([{ key: "main", role: "main", name: "" }, { key: "b", role: "button", name: "Pause music", parent: "main" }]);
    expect(judged({}, withButton)).toEqual(["inconclusive"]);
  });

  it("names each element by its place among its kind", () => {
    const facts = observe({ media: [media({ tag: "video", controls: true }), media({ tag: "audio" }), media({ tag: "audio", controls: true })] });
    expect(observed(audioControl, facts).map((text) => text.split(" element")[0])).toEqual(["the page's 1st video", "the page's 1st audio", "the page's 2nd audio"]);
  });
});

describe("rule.page.bypass-blocks (2.4.1)", () => {
  const links = (count: number, parent?: string) =>
    Array.from({ length: count }, (_, index) => ({ key: `l${index}`, role: "link", name: `Section ${index + 1}`, states: { focusable: true as const }, ...(parent ? { parent } : {}) }));
  const content = { key: "c", role: "StaticText", name: "Welcome to the shop" };
  const nav = (count: number, extra: Parameters<typeof fakeSnapshot>[0] = []) => fakeSnapshot([{ key: "nav", role: "navigation", name: "" }, ...links(count, "nav"), ...extra, content]);
  const skip = (over = {}) => ({ text: "Skip to content", fragment: "content", targetExists: true, linkIndex: 0, ...over });

  it(`suspects a block of ${LINK_BLOCK} or more links before the content with no way past them`, () => {
    expect(verdicts(bypassBlocks, observe({}, nav(LINK_BLOCK)))).toEqual(["suspected_failure"]);
    expect(run(bypassBlocks, observe({}, nav(8)))[0]!.element?.key).toBe("l0");
    // Links outside a navigation landmark, with separators between them, count too.
    const bare = fakeSnapshot([...links(6).flatMap((link) => [link, { key: `${link.key}-sep`, role: "StaticText", name: "|" }]), content]);
    expect(verdicts(bypassBlocks, observe({}, bare))).toEqual(["suspected_failure"]);
  });

  it("passes the same block with a skip link, a main landmark or a heading", () => {
    expect(verdicts(bypassBlocks, observe({ skipLinks: [skip()] }, nav(8)))).toEqual(["pass"]);
    expect(verdicts(bypassBlocks, observe({}, nav(8, [{ key: "main", role: "main", name: "" }])))).toEqual(["pass"]);
    expect(verdicts(bypassBlocks, observe({}, nav(8, [{ key: "h", role: "heading", name: "Shop", level: 1 }])))).toEqual(["pass"]);
  });

  it("doesn't take a skip link whose target is missing, or one after the block", () => {
    expect(verdicts(bypassBlocks, observe({ skipLinks: [skip({ targetExists: false })] }, nav(8)))).toEqual(["suspected_failure"]);
    expect(observed(bypassBlocks, observe({ skipLinks: [skip({ targetExists: false })] }, nav(8)))[0]).toMatch(/#content points to no element/);
    expect(verdicts(bypassBlocks, observe({ skipLinks: [skip({ linkIndex: 9 })] }, nav(8)))).toEqual(["suspected_failure"]);
  });

  it("passes a page whose content starts after fewer links, and is inconclusive on a page of links alone", () => {
    expect(verdicts(bypassBlocks, observe({}, nav(LINK_BLOCK - 1)))).toEqual(["pass"]);
    expect(verdicts(bypassBlocks, observe({}, fakeSnapshot([{ key: "nav", role: "navigation", name: "" }, ...links(8, "nav")])))).toEqual(["inconclusive"]);
  });
});

describe("PAGE_CHECKS", () => {
  it("holds the four checks, all in CHECKS, each with its rule in kb/rules for the same criterion (#201)", () => {
    expect(PAGE_CHECKS.map((check) => check.ruleId)).toEqual(RULES.map((theRule) => theRule.id));
    for (const check of PAGE_CHECKS) {
      expect(CHECKS).toContain(check);
      expect(rules.latest(check.ruleId)).toMatchObject({ version: check.ruleVersion, wcag: ruleOf(check).wcag });
    }
    const judged = judge({ runId: "run_page", observations: [observe({ title: "", hasTitleElement: false, lang: null })], checks: PAGE_CHECKS, rules, severity });
    expect(judged.findings.map((finding) => [finding.rule.id, finding.verdict, finding.wcag])).toEqual([
      ["rule.page.title", "confirmed_failure", ["2.4.2"]],
      ["rule.page.language", "confirmed_failure", ["3.1.1"]],
    ]);
  });

  it("finds every defect on one page, each verdict one its check emits, with the observation's evidence", () => {
    const page = fakeSnapshot([{ key: "nav", role: "navigation", name: "" }, ...Array.from({ length: 6 }, (_, index) => ({ key: `l${index}`, role: "link", name: `Link ${index}`, parent: "nav", states: { focusable: true as const } })), { key: "c", role: "StaticText", name: "Hello" }]);
    const media: MediaFacts = { tag: "audio", autoplay: true, paused: false, muted: false, volume: 1, loop: true, duration: 10, stream: false, controls: false, currentTime: 0.1, ended: false, readyState: 4, played: 0.1, later: { paused: false, muted: false, volume: 1, currentTime: 3.1, ended: false, played: 3.1 } };
    const observation = observe({ title: "", lang: "xx", media: [media] }, page);
    const results = PAGE_CHECKS.flatMap((check) => run(check, observation).map((entry) => ({ check, entry })));
    expect(results.map(({ entry }) => [entry.ruleId, entry.verdict])).toEqual([
      ["rule.page.title", "confirmed_failure"],
      ["rule.page.language", "confirmed_failure"],
      ["rule.media.audio-control", "confirmed_failure"],
      ["rule.page.bypass-blocks", "suspected_failure"],
    ]);
    for (const { check, entry } of results) {
      expect(check.emits).toContain(entry.verdict);
      expect(entry.criteria).toEqual(ruleOf(check).wcag);
      expect(entry.observation.browser.evidence.length).toBeGreaterThan(0);
    }
  });
});
