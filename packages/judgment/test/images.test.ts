// The 1.1.1 check and the 1.4.5 candidates (decision #191) on image facts built here: each condition
// and each inconclusive edge. The rule isn't in kb/rules yet, so it is defined here, and the check
// isn't in CHECKS.

import { describe, expect, it } from "vitest";
import type { ImageFacts, ImagesFacts, Observation, Rule } from "@ally-ai/shared";
import { CHECKS } from "../src/checks/index.ts";
import { IMAGE_CHECKS, imagesOfTextCandidates, judgeImage, textAlternative } from "../src/checks/images.ts";

const RULE: Rule = {
  id: textAlternative.ruleId, version: 1, wcag: ["1.1.1"], appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { suspected_failure: ["the facts show no text alternative"], pass: ["a text alternative is present"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
};

const image = (fields: Partial<ImageFacts> = {}): ImageFacts => ({
  kind: "img", key: "k1", name: "", alt: null, altWords: 0, altIsFileName: false, labelled: false, ariaLabelled: false, presentational: false, explicitImgRole: false, hidden: null, width: 40, height: 40, ...fields,
});

const observationWith = (images: ImagesFacts, url = "https://images.test/"): Observation =>
  ({ browser: { after: { url, nodes: {}, order: [] }, probes: [], evidence: [], facts: { images } } }) as unknown as Observation;

const verdictOf = (fields: Partial<ImageFacts>) => judgeImage(image(fields), "the image")?.verdict ?? null;

describe("judgeImage (1.1.1)", () => {
  it.each<[string, Partial<ImageFacts>, string | null]>([
    ["an img with no alt", {}, "suspected_failure"],
    ["an alt that is a file name", { alt: "IMG_0042.png", name: "IMG_0042.png", altWords: 1, altIsFileName: true }, "suspected_failure"],
    ["a role=img with no name", { kind: "role-img", explicitImgRole: true }, "suspected_failure"],
    ["an image input with no name (Chromium's own Submit)", { kind: "input-image", name: "Submit" }, "suspected_failure"],
    ["an image input with alt=\"\"", { kind: "input-image", alt: "", name: "Submit" }, "suspected_failure"],
    ["an area with no alt", { kind: "area", key: undefined }, "suspected_failure"],
    ["an svg with role img and no name", { kind: "svg", explicitImgRole: true }, "suspected_failure"],
    ["an img with no alt in a named button", { interactive: { key: "k2", role: "button", named: true, onlyContent: false } }, "suspected_failure"],
    ["a decorative img (alt=\"\", not in the tree)", { key: undefined, alt: "" }, null],
    ["a presentational img", { presentational: true }, null],
    ["an img with a real alt", { alt: "A red bicycle", name: "A red bicycle", altWords: 3 }, "pass"],
    ["an img named by aria-label", { name: "Chart", labelled: true, ariaLabelled: true }, "pass"],
    ["a file-name alt overridden by aria-label", { alt: "IMG_0042.png", name: "Sales chart", altIsFileName: true, labelled: true, ariaLabelled: true }, "pass"],
    // alt comes before title in the name computation, so the user still gets the file name.
    ["a file-name alt beside a title", { alt: "IMG_0042.png", name: "IMG_0042.png", altWords: 1, altIsFileName: true, labelled: true }, "suspected_failure"],
    ["an image input's file-name alt beside a title", { kind: "input-image", alt: "go.png", name: "go.png", altWords: 1, altIsFileName: true, labelled: true }, "suspected_failure"],
    ["an area's file-name alt beside a title", { kind: "area", key: undefined, alt: "europe.gif", altWords: 1, altIsFileName: true, labelled: true }, "suspected_failure"],
    ["an area's file-name alt overridden by aria-label", { kind: "area", key: undefined, alt: "europe.gif", altWords: 1, altIsFileName: true, labelled: true, ariaLabelled: true }, "pass"],
    ["a 0 px img with no alt (still in the tree)", { width: 0, height: 0 }, "suspected_failure"],
    ["an image input with an alt", { kind: "input-image", alt: "Search", name: "Search" }, "pass"],
    ["an area with an alt", { kind: "area", key: undefined, alt: "Europe" }, "pass"],
    ["an svg with a <title>", { kind: "svg", name: "Chart", labelled: true }, "pass"],
    ["a canvas with fallback text", { kind: "canvas", fallback: { text: "Sales went up", elements: 0 } }, "pass"],
    ["an aria-hidden img", { hidden: "aria-hidden" }, null],
    ["an img that isn't rendered", { hidden: "not-rendered", width: 0, height: 0 }, null],
    ["an img alone in an unnamed link", { interactive: { key: "k2", role: "link", named: false, onlyContent: true } }, null],
    ["an img alone in an unnamed button", { interactive: { key: "k2", role: "button", named: false, onlyContent: true } }, null],
  ])("%s: %s", (_, fields, expected) => {
    expect(verdictOf(fields)).toBe(expected);
  });

  it.each<[string, Partial<ImageFacts>]>([
    ["an svg with no role and no name", { kind: "svg" }],
    ["a canvas with no role, name or fallback", { kind: "canvas", fallback: { text: "", elements: 0 } }],
    ["an alt of spaces only", { alt: " " }],
    ["an area with alt=\"\"", { kind: "area", key: undefined, alt: "" }],
  ])("is inconclusive for %s", (_, fields) => {
    expect(verdictOf(fields)).toBe("inconclusive");
  });

  it("names the file in a file-name failure, and the named control around an image with no alt", () => {
    expect(judgeImage(image({ alt: "IMG_0042.png", altIsFileName: true, name: "IMG_0042.png" }), "the page's 1st img element")?.observed).toContain('("IMG_0042.png")');
    expect(judgeImage(image({ interactive: { role: "link", named: true, onlyContent: false } }), "x")?.observed).toContain("inside a link that is named by other content");
  });
});

describe("textAlternative over a page's image facts", () => {
  it("gives one suspected per image with its key, and folds passes and inconclusives to one each per page", () => {
    const facts: ImagesFacts = {
      images: [
        image({ key: "a" }),
        image({ key: "b", kind: "role-img", explicitImgRole: true }),
        image({ key: "c", name: "Logo", alt: "Logo", altWords: 1 }),
        image({ key: "d", name: "Team", alt: "Team", altWords: 1 }),
        image({ key: "e", kind: "svg" }),
        image({ key: undefined, alt: "" }),
      ],
      imagesNotRead: 0,
    };
    const results = textAlternative.run([observationWith(facts)], RULE);
    expect(results.map((entry) => [entry.verdict, entry.element?.key ?? "page"])).toEqual([
      ["suspected_failure", "a"],
      ["suspected_failure", "b"],
      ["inconclusive", "page"],
      ["pass", "page"],
    ]);
    expect(results.map((entry) => entry.observed)).toEqual([
      "the page's 1st img element is shown with no text alternative",
      "the page's 1st element with role img is shown with no text alternative",
      "the page's 1st svg element is shown with no text alternative and no role, so whether it is decorative or carries meaning is unknown",
      "2 images have a text alternative; the first, the page's 2nd img element has an accessible name",
    ]);
    expect(results.every((entry) => entry.strength === "dom" && entry.criteria.join() === "1.1.1")).toBe(true);
  });

  it("is inconclusive for images past the reader's limit, and judges each page once", () => {
    const facts: ImagesFacts = { images: [image({ name: "Logo", alt: "Logo" })], imagesNotRead: 3 };
    const results = textAlternative.run([observationWith(facts), observationWith(facts), observationWith({ images: [], imagesNotRead: 0 }, "https://images.test/next")], RULE);
    expect(results.map((entry) => [entry.verdict, entry.observed])).toEqual([
      ["inconclusive", "3 image(s) past the probe's limit weren't read"],
      ["pass", "the page's 1st img element has an accessible name"],
    ]);
  });

  it("gives nothing on a page with no images or no image facts", () => {
    expect(textAlternative.run([observationWith({ images: [], imagesNotRead: 0 })], RULE)).toEqual([]);
    const noFacts = { browser: { after: { url: "https://images.test/", nodes: {}, order: [] }, probes: [], evidence: [] } } as unknown as Observation;
    expect(textAlternative.run([noFacts], RULE)).toEqual([]);
  });

  it("is exported but not in CHECKS until its rule is in kb/rules", () => {
    expect(IMAGE_CHECKS).toEqual([textAlternative]);
    expect(CHECKS.some((check) => check.ruleId === textAlternative.ruleId)).toBe(false);
    expect(CHECKS).not.toContain(textAlternative);
  });
});

describe("imagesOfTextCandidates (1.4.5)", () => {
  it("picks shown images with alt words or a text-like shape, in order, and gives no verdict", () => {
    const facts: ImagesFacts = {
      images: [
        image({ key: "square-no-alt" }),
        image({ key: "banner", alt: "Sign up today", altWords: 3, width: 300, height: 60 }),
        image({ key: "logo", alt: "Acme", altWords: 1, width: 80, height: 80 }),
        image({ key: "wide-no-alt", width: 200, height: 40 }),
        image({ key: "tiny", alt: "Go", altWords: 1, width: 12, height: 12 }),
        image({ key: "hidden", alt: "Sale", altWords: 1, hidden: "aria-hidden" }),
        image({ key: undefined, kind: "area", alt: "Europe", altWords: 1 }),
      ],
      imagesNotRead: 0,
    };
    const candidates = imagesOfTextCandidates(facts);
    expect(candidates.map((entry) => [entry.key, entry.reasons])).toEqual([
      ["banner", ["alt-words", "text-shaped"]],
      ["logo", ["alt-words"]],
      ["wide-no-alt", ["text-shaped"]],
    ]);
    expect(candidates[0]).toEqual({ index: 1, key: "banner", kind: "img", width: 300, height: 60, altWords: 3, reasons: ["alt-words", "text-shaped"] });
    for (const candidate of candidates) expect(Object.keys(candidate)).not.toContain("verdict");
  });

  it("is cut to the limit, keeping page order among equals", () => {
    const facts: ImagesFacts = { images: Array.from({ length: 30 }, (_, at) => image({ key: `k${at}`, alt: "Sale now", altWords: 2 })), imagesNotRead: 0 };
    expect(imagesOfTextCandidates(facts).map((entry) => entry.key)).toEqual(Array.from({ length: 20 }, (_, at) => `k${at}`));
    expect(imagesOfTextCandidates(facts, 2)).toHaveLength(2);
  });
});
