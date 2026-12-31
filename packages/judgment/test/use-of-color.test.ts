// The 1.4.1 link check (decision #193) on hand-built link cue facts. Its rule isn't in kb/rules yet,
// so the test defines it here, and the check is kept out of CHECKS.

import { describe, expect, it } from "vitest";
import type { LinkCueFacts, LinkCueStyle, Observation, Rgba, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/index.ts";
import { linksByColorOnly, linkVerdict, restingCues, stateChanges, USE_OF_COLOR_CHECKS } from "../src/checks/use-of-color.ts";
import { fakeObservation, fakeSnapshot } from "./fakes.ts";

const RULE: Rule = {
  id: "rule.color.link-in-text", version: 1, wcag: ["1.4.1"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the link shows no cue but colour"], pass: ["the link shows another cue"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["the colours are unknown"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const TEXT: Rgba = { r: 0x1b, g: 0x22, b: 0x30, a: 1 };
/** 1.79:1 against TEXT. */
const DARK_BLUE: Rgba = { r: 0x3a, g: 0x4a, b: 0x6b, a: 1 };
/** 3.10:1 against TEXT. */
const BRIGHT_BLUE: Rgba = { r: 0x0b, g: 0x5f, b: 0xff, a: 1 };

const plain: LinkCueStyle = { decorations: [], fontWeight: 400, fontStyle: "normal", borderBottom: false, background: false, boxShadow: false, outline: false, generated: false };
const link = (overrides: Partial<LinkCueFacts> = {}): LinkCueFacts => ({
  key: "l1", rest: plain, hover: plain, focus: { ...plain, outline: true },
  around: { decorations: [], fontWeight: 400, fontStyle: "normal" },
  backgroundKnown: true, painted: DARK_BLUE, aroundPainted: TEXT, ...overrides,
});
const unknownLink = (key: string, reason: "gradient" | "image") => link({ key, backgroundKnown: false, unknown: [reason], painted: undefined, aroundPainted: undefined });

function observe(links: LinkCueFacts[], linksNotRead = 0, url?: string, linksNotJudged = 0): Observation {
  const view = fakeSnapshot([{ key: "l1", role: "link", name: "the terms" }]);
  const observation = fakeObservation({ scenario: "initial-state", after: url ? { ...view, url } : view });
  observation.browser.facts = {
    page: { title: "T", hasTitleElement: true, lang: "en", xmlLang: null, media: [], skipLinks: [], linkCount: links.length },
    linkCues: { links, linksNotRead, linksNotJudged },
  };
  return observation;
}
const run = (...observations: Observation[]) => linksByColorOnly.run(observations, RULE);

describe("each link's verdict", () => {
  it("reports a coloured link under 3:1 with no other cue", () => {
    const judged = linkVerdict(link());
    expect(judged.verdict).toBe("suspected_failure");
    expect("observed" in judged && judged.observed).toBe("the link inside a sentence shows no cue but its colour, and its colour is #3a4a6b against the #1b2230 of the text around it: 1.79:1, under 3:1");
  });

  it("passes a link at 3:1 or more with an underline on hover and focus", () => {
    const underlined = { ...plain, decorations: ["underline" as const] };
    expect(linkVerdict(link({ painted: BRIGHT_BLUE, hover: underlined, focus: underlined })).verdict).toBe("pass");
  });

  it("reports a link at 3:1 or more with a cue on focus only, or on hover only", () => {
    const onFocus = linkVerdict(link({ painted: BRIGHT_BLUE }));
    expect(onFocus.verdict).toBe("suspected_failure");
    expect("observed" in onFocus && onFocus.observed).toBe("the link inside a sentence shows no cue but its colour (#0b5fff against the #1b2230 of the text around it: 3.10:1), and nothing but its colour changes when it is hovered");
    const onHover = linkVerdict(link({ painted: BRIGHT_BLUE, hover: { ...plain, decorations: ["underline"] }, focus: plain }));
    expect("observed" in onHover && onHover.observed).toMatch(/changes when it is focused$/);
    const neither = linkVerdict(link({ painted: BRIGHT_BLUE, focus: plain }));
    expect("observed" in neither && neither.observed).toMatch(/changes when it is hovered or focused$/);
  });

  it("passes a link with any cue at rest, whatever its colour or background", () => {
    const cues: Partial<LinkCueStyle>[] = [
      { decorations: ["underline"] }, { decorations: ["overline"] }, { borderBottom: true }, { background: true },
      { boxShadow: true }, { outline: true }, { generated: true }, { fontWeight: 700 }, { fontWeight: 600 }, { fontStyle: "italic" },
    ];
    for (const cue of cues) {
      expect(linkVerdict(link({ rest: { ...plain, ...cue } })).verdict, JSON.stringify(cue)).toBe("pass");
      expect(linkVerdict(unknownLink("l1", "gradient")).verdict).toBe("inconclusive");
      expect(linkVerdict({ ...unknownLink("l1", "gradient"), rest: { ...plain, ...cue } }).verdict, JSON.stringify(cue)).toBe("pass");
    }
  });

  it("counts no cue the text around it shares, and no weight under 200 apart", () => {
    const underlinedAround = link({ rest: { ...plain, decorations: ["underline"] }, around: { decorations: ["underline"], fontWeight: 400, fontStyle: "normal" } });
    expect(restingCues(underlinedAround)).toEqual([]);
    expect(linkVerdict(underlinedAround).verdict).toBe("suspected_failure");
    expect(restingCues(link({ rest: { ...plain, fontWeight: 500 } }))).toEqual([]);
    expect(restingCues(link({ rest: { ...plain, fontStyle: "italic" }, around: { decorations: [], fontWeight: 400, fontStyle: "italic" } }))).toEqual([]);
    expect(restingCues(link({ rest: { ...plain, decorations: ["line-through", "underline"] }, around: { decorations: ["underline"], fontWeight: 400, fontStyle: "normal" } }))).toEqual(["a line-through"]);
  });

  it("is inconclusive when the colours are unknown and no cue shows at rest", () => {
    expect(linkVerdict(unknownLink("l1", "image")).verdict).toBe("inconclusive");
    expect(linkVerdict({ ...link(), painted: undefined }).verdict).toBe("inconclusive");
  });

  it("passes exactly 3:1 and reports just under it", () => {
    // Grey on black: the channel whose ratio to black is exactly 3 (luminance 0.1).
    const channel = (luminance: number) => 255 * (1.055 * luminance ** (1 / 2.4) - 0.055);
    const black: Rgba = { r: 0, g: 0, b: 0, a: 1 };
    const at = (ratio: number): Rgba => ({ r: channel(ratio * 0.05 - 0.05), g: channel(ratio * 0.05 - 0.05), b: channel(ratio * 0.05 - 0.05), a: 1 });
    const cued = { ...plain, decorations: ["underline" as const] };
    expect(linkVerdict(link({ painted: at(3), aroundPainted: black, hover: cued, focus: cued })).verdict).toBe("pass");
    expect(linkVerdict(link({ painted: at(2.999), aroundPainted: black, hover: cued, focus: cued })).verdict).toBe("suspected_failure");
  });

  it("tells what changes on hover or focus", () => {
    expect(stateChanges(plain, plain)).toEqual([]);
    expect(stateChanges({ ...plain, outline: true }, plain)).toEqual(["an outline"]);
    expect(stateChanges(plain, { ...plain, decorations: ["underline"] })).toEqual(["no decoration line"]);
    expect(stateChanges({ ...plain, generated: true, fontWeight: 700 }, plain)).toEqual(["generated content", "weight 700"]);
    expect(stateChanges(plain, { ...plain, background: true })).toEqual(["no background"]);
  });
});

describe("the check over a run", () => {
  it("reports each failing link on its element, folds the unknowns and the uncounted into one inconclusive, and passes the rest once", () => {
    const results = run(observe([link(), unknownLink("l2", "gradient"), unknownLink("l3", "image"), link({ key: "l4", rest: { ...plain, decorations: ["underline"] } })], 3, undefined, 1));
    expect(results.map((entry) => entry.verdict)).toEqual(["suspected_failure", "inconclusive", "pass"]);
    expect(results[0]!.element?.key).toBe("l1");
    expect(results[0]!.criteria).toEqual(["1.4.1"]);
    expect(results[0]!.assumptions).toHaveLength(1);
    expect(results[1]!.observed).toBe("2 link(s) inside a sentence show no cue but colour, and their colours couldn't be worked out from computed styles (gradient, image); 1 link(s) inside a sentence couldn't be judged: no shown text was found around them, or of theirs when hovered or focused; 3 link(s) that may be inside a sentence, past the probe's limit, weren't read");
    expect(results[2]!.observed).toBe("1 link(s) inside a sentence show a cue besides colour, or 3:1 and a cue on hover and focus");
  });

  it("never lets a page with a link it couldn't judge or didn't read get only a pass", () => {
    const passing = link({ key: "l4", rest: { ...plain, decorations: ["underline"] } });
    for (const [notRead, notJudged] of [[0, 1], [1, 0], [5, 2]] as const) {
      expect(run(observe([passing], notRead, undefined, notJudged)).map((entry) => entry.verdict)).toEqual(["inconclusive", "pass"]);
    }
    expect(run(observe([passing])).map((entry) => entry.verdict)).toEqual(["pass"]);
  });

  it("judges each page once, from its first observation with link cues", () => {
    expect(run(observe([link()]), observe([link({ key: "l9" })])).map((entry) => entry.element?.key)).toEqual(["l1"]);
    expect(run(observe([link()]), observe([link()], 0, "https://example.test/other"))).toHaveLength(2);
  });

  it("gives nothing for a page with no link cue facts, or none inside a sentence", () => {
    const none = fakeObservation({ scenario: "initial-state", after: fakeSnapshot([]) });
    expect(run(none)).toEqual([]);
    expect(run(observe([]))).toEqual([]);
  });

  it("is exported and is not in CHECKS", () => {
    expect(USE_OF_COLOR_CHECKS).toEqual([linksByColorOnly]);
    expect(CHECKS).not.toContain(linksByColorOnly);
    expect(CHECKS.map((check) => check.ruleId)).not.toContain(linksByColorOnly.ruleId);
  });
});
