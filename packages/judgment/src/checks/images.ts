// The 1.1.1 Non-text Content check over the image facts (decision #191, wave 2 card 1), and the
// candidates for the later 1.4.5 Images of Text screenshot pass. Exported but not in CHECKS: judge()
// throws for a check whose rule isn't loaded, and the rule file lands with its rule card.
//
// Code sees only whether a text alternative is there, never whether it is equivalent, so a pass means
// "an alternative is present" and a failure is at most suspected. Each image is judged on its own:
// - Hidden (aria-hidden, display: none or visibility: hidden): no verdict. A 0 px image is judged.
// - The only content of a link or button with no name: no verdict, rule.controls.accessible-name has it.
// - Marked decorative (`alt=""`, or role none or presentation) with no other name: no verdict. An image
//   input is a button and can't be decorative; an `area` with `alt=""` may rely on another area of its map.
// - Its `alt` is a file name and no ARIA name overrides it (a title doesn't: alt comes first): suspected.
// - It has a text alternative (a name in the tree, an `alt`, aria-label or -labelledby, title, an svg
//   `<title>`, a canvas's fallback content): pass, folded to one result per page.
// - No alternative: suspected for an img, image input, area or anything with role img; inconclusive for
//   an svg or canvas with no role, which may be decorative and isn't marked either way.
// Inconclusives and passes are folded to one result per page, naming how many and the first.

import type { ImageFacts, ImageKind, ImagesFacts } from "@ally-ai/shared";
import type { Check, CheckResult, ResultVerdict } from "../types.ts";
import { factsPagesOf, ordinal, result } from "./util.ts";

type Judged = { verdict: Exclude<ResultVerdict, "confirmed_failure">; observed: string; assumptions?: string[] } | null;

const KIND_NAMES: Record<ImageKind, string> = { img: "img element", "input-image": "image input", area: "image map area", svg: "svg element", canvas: "canvas element", "role-img": "element with role img" };

const blank = (text: string | null) => text !== null && text !== "" && text.trim() === "";
const filled = (text: string | null) => text !== null && text.trim() !== "";

/**
 * Its text alternative, as a phrase, or null when it has none. An image in the tree is named by the
 * tree, which already weighs alt, ARIA, title and an svg's <title>. An image input and an area are
 * named by their attributes: Chromium names an image input "Submit" when the author gave nothing, and
 * an area is named from its own attributes alike (its link in the tree has no box, so
 * rule.controls.accessible-name, which judges shown controls only, never sees it).
 */
function alternativeOf(image: ImageFacts): string | null {
  const byAttributes = image.kind === "input-image" || image.kind === "area" || image.key === undefined;
  if (byAttributes) return filled(image.alt) ? "an alt" : image.labelled ? "an author-given name" : null;
  if (image.name !== "") return "an accessible name";
  if (image.kind === "canvas" && image.fallback && (image.fallback.text !== "" || image.fallback.elements > 0)) return "fallback content";
  return null;
}

/** Marked decorative (`alt=""`, or role none or presentation) and named by nothing else. An image input is a button, never decorative. */
function decorative(image: ImageFacts): boolean {
  if (image.kind === "input-image" || (image.alt !== "" && !image.presentational)) return false;
  return image.key === undefined || image.kind === "area" ? !image.labelled : image.name === "";
}

/** One image of a page; `name` is "the page's 2nd img element". */
export function judgeImage(image: ImageFacts, name: string): Judged {
  if (image.hidden !== null) return null;
  const ancestor = image.interactive;
  if (ancestor && !ancestor.named && ancestor.onlyContent) return null;
  if (decorative(image)) {
    if (image.kind === "area") return { verdict: "inconclusive", observed: `${name} has alt="", which is allowed only when another area of its map leads to the same place and has a name` };
    return null;
  }
  if (image.altIsFileName && !image.ariaLabelled) {
    return {
      verdict: "suspected_failure",
      observed: `${name}'s alt is a file name ("${image.alt}"), which says nothing of what the image shows or does`,
      assumptions: ["a file name that is also a fitting description (a download named after the file) isn't told apart"],
    };
  }
  const alternative = alternativeOf(image);
  if (alternative) return { verdict: "pass", observed: `${name} has ${alternative}` };
  if (blank(image.alt)) return { verdict: "inconclusive", observed: `${name} has an alt of spaces only, which Chromium exposes as an image with no name, and which may have been meant as decorative` };
  if ((image.kind === "svg" || image.kind === "canvas") && !image.explicitImgRole) {
    return { verdict: "inconclusive", observed: `${name} is shown with no text alternative and no role, so whether it is decorative or carries meaning is unknown` };
  }
  const how = image.kind === "input-image" || image.kind === "area" ? "no alt, aria-label, aria-labelledby or title" : "no text alternative";
  return {
    verdict: "suspected_failure",
    observed: `${name} is shown with ${how}${ancestor?.named ? `, inside a ${ancestor.role} that is named by other content` : ""}`,
    assumptions: ["a decorative image still needs alt=\"\" or to be hidden, so a missing alternative stands; only its severity depends on the image", "an alternative the page gives in a way code can't see (a caption not tied to it) isn't counted"],
  };
}

/** rule.images.text-alternative v1 (1.1.1): every shown, non-decorative image has a text alternative that isn't a file name. */
export const textAlternative: Check = {
  ruleId: "rule.images.text-alternative",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const { observation, facts } of factsPagesOf(observations, "images")) {
      const counts: Record<string, number> = {};
      const open: string[] = [];
      const met: string[] = [];
      for (const image of facts.images) {
        counts[image.kind] = (counts[image.kind] ?? 0) + 1;
        const judged = judgeImage(image, `the page's ${ordinal(counts[image.kind]!)} ${KIND_NAMES[image.kind]}`);
        if (!judged) continue;
        if (judged.verdict === "inconclusive") open.push(judged.observed);
        else if (judged.verdict === "pass") met.push(judged.observed);
        else out.push(result(this, rule, { observation, strength: "dom", verdict: judged.verdict, observed: judged.observed, assumptions: judged.assumptions ?? [], ...(image.key ? { element: { key: image.key } } : {}) }));
      }
      const unsettled = [
        ...(open.length > 0 ? [open.length === 1 ? open[0]! : `${open.length} images need a person; the first, ${open[0]!}`] : []),
        ...(facts.imagesNotRead > 0 ? [`${facts.imagesNotRead} image(s) past the probe's limit weren't read`] : []),
      ];
      if (unsettled.length > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "inconclusive", observed: unsettled.join("; ") }));
      if (met.length > 0) out.push(result(this, rule, { observation, strength: "dom", verdict: "pass", observed: met.length === 1 ? met[0]! : `${met.length} images have a text alternative; the first, ${met[0]!}` }));
    }
    return out;
  },
};

export const IMAGE_CHECKS: Check[] = [textAlternative];

/** Why an image may be an image of text: an `alt` with words, or a shape wider than twice its height, like a line of text. */
export type ImageOfTextReason = "alt-words" | "text-shaped";

/** An image the later 1.4.5 screenshot pass should look at. A candidate is not a verdict. */
export interface ImageOfTextCandidate {
  /** Its place in `ImagesFacts.images`. */
  index: number;
  key?: string;
  kind: ImageKind;
  width: number;
  height: number;
  altWords: number;
  reasons: ImageOfTextReason[];
}

/** Smaller than this, an image can't hold legible text: no candidate. */
export const MIN_TEXT_IMAGE = { width: 16, height: 8 };
export const MAX_IMAGE_OF_TEXT_CANDIDATES = 20;

/**
 * The shown images that may be images of text, for the 1.4.5 screenshot pass: at least 16 by 8 px and
 * either an `alt` with words or a shape at least twice as wide as high. An area is drawn on an image
 * that is judged itself, so it is left out. Ordered by reasons, then alt words, then size, then page
 * order, and cut to `max`. Gives no verdict: 1.4.5 has no code-only one.
 */
export function imagesOfTextCandidates(facts: ImagesFacts, max = MAX_IMAGE_OF_TEXT_CANDIDATES): ImageOfTextCandidate[] {
  const candidates = facts.images.flatMap((image, index): ImageOfTextCandidate[] => {
    if (image.hidden !== null || image.kind === "area") return [];
    if (image.width < MIN_TEXT_IMAGE.width || image.height < MIN_TEXT_IMAGE.height) return [];
    const reasons: ImageOfTextReason[] = [...(image.altWords > 0 ? (["alt-words"] as const) : []), ...(image.width >= 2 * image.height ? (["text-shaped"] as const) : [])];
    if (reasons.length === 0) return [];
    return [{ index, ...(image.key ? { key: image.key } : {}), kind: image.kind, width: image.width, height: image.height, altWords: image.altWords, reasons }];
  });
  return candidates
    .sort((a, b) => b.reasons.length - a.reasons.length || b.altWords - a.altWords || b.width * b.height - a.width * a.height || a.index - b.index)
    .slice(0, max);
}
