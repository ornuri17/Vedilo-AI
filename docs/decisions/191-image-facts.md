# Image facts in the view facts, a code-only check for 1.1.1 and candidates for 1.4.5

Date: 2026-12-30 · Status: Agent-decided (tech lead on #70, "Technical plan (wave 2 detection code)", card 1; engineer, issue #191, the choices marked as the engineer's). Feature H (#70), wave 2, code only. Nothing protected changes: the rule file, spec rows, `scope.ts`, fixtures, the registration in `CHECKS` and `checks/index.ts`, and `audit`'s needs come with the rule card, which Or merges.

**Decision.** Nothing read a view's images, so 1.1.1 couldn't be judged. The `images` group that decision #190 declared on `ViewFacts` is now read, and a check and a candidate picker read it:

- `ImagesFacts` (`packages/shared/src/image-facts.ts`). For each image of the top document and its open shadow roots, at most 200 (the rest counted in `imagesNotRead`), it holds:
  - its kind (`img`, `input-image`, `area`, outermost `svg`, `canvas`, or `role-img` for any other element with role img), its tree key and its name in the tree;
  - its `alt` (whitespace collapsed, scrubbed, then cut to 80 characters), the word count of `alt`, and whether `alt` is a file name;
  - whether the author named it another way (aria-labelledby that points to text, aria-label, title, an svg's `<title>`), and apart from that whether it has an ARIA name (aria-labelledby or aria-label), the only names that come before `alt`;
  - whether its role is none or presentation, whether role img is written on it, and whether it is hidden (`aria-hidden`, or not rendered);
  - its rendered size, the nearest link, button or other control around it (key, role, whether named, whether its images are all it shows), and a canvas's fallback content (text and element count).
- `readImages` (`packages/capture/src/images.ts`), called by `readViewFacts` as card 0 set up.
- `packages/judgment/src/checks/images.ts` exports `textAlternative` (`rule.images.text-alternative` v1, in `IMAGE_CHECKS`) and `imagesOfTextCandidates()`. Neither is in `CHECKS` or `checks/index.ts`: `judge()` throws for a check whose rule isn't loaded, and the rule card adds both.

**Why.** Code can see that no text alternative is there, or that `alt` is a file name. It can't see whether an alternative that is there is equivalent, or whether an image shows text. So a missing one is Suspected, a pass only says one is present, and 1.4.5 gets candidates for the later screenshot pass, never a verdict.

## Choices from the plan (tech lead)

- An image that is the only content of a link or button with no name is left to `rule.controls.accessible-name`, so one defect gives one finding.
- No source is kept. All page text is scrubbed and cut. No model call and no screenshot.
- The reader is capped, and the PR reports the added time on fx-01 and on the largest fixture.

## The engineer's choices

- **What the check says, per image** (each image on its own; inconclusives and passes are folded to one result per page, as in decision #172):
  - hidden: no verdict;
  - alone in an unnamed link or button (nothing in it but images): no verdict, for `accessible-name`;
  - decorative (`alt=""`, or role none or presentation, and no other name): no verdict;
  - `alt` is a file name and no ARIA name overrides it: suspected. A title doesn't clear it: `alt` comes before `title` in the name of an img, image input and area, so the user still hears the file name;
  - a text alternative is present: pass;
  - an `alt` of spaces only: inconclusive (Chromium shows it as an image with no name, not as decorative, but the author may have meant decorative);
  - an `area` with `alt=""`: inconclusive (allowed only when another area of the map goes to the same place);
  - nothing at all: suspected for `img`, image input, `area` and anything with role img; inconclusive for an `svg` or `canvas` with no role, which may be decorative and isn't marked either way;
  - images past the cap: inconclusive.
- **An image input and an `area` are named by their attributes,** not by the tree. Chromium names an image input with no `alt` "Submit", which isn't the author's alternative. An `area` is a link in the tree with no box, so `accessible-name`, which judges shown controls only, never reports it: 1.1.1 does, with no double finding. An image input is a button, so `alt=""` on one is a failure, never decorative.
- **Every other image is named by the tree,** which already weighs `alt`, ARIA, title and an svg's `<title>`. So an `alt=""` image with a title is decorative, as Chromium treats it. An image that isn't in the tree (an empty canvas) is named by its attributes.
- **A file name** is one word that ends in an image file extension (png, jpg, gif, svg, webp and the like), or the same text as the last part of the image's source path when that part has an extension (`/\.[a-z0-9]{2,5}$/`, so `photo.jxl` counts too). An extensionless part (`/icons/search`, `/team/Jane%20Doe`, common on CDNs) is often the very words the image stands for, so matching it would report a good `alt`. The source is compared in the page and never leaves it. A word list ("image", "photo") is not used: it would only work in English, and whether a word is meaningful is the model's question.
- **An image in a named control with no `alt`** (an icon next to a button's text) is suspected: the failure is still there (F65), and only its severity is lower.
- **Hidden** means hidden from users: `aria-hidden="true"` on it or an ancestor, or not rendered (`checkVisibility` false: `display: none`, `visibility: hidden`, or in such an ancestor). A 0 px image is not hidden: Chromium keeps it in the tree, where a screen reader reaches it, so it is judged like any other (a 0 px img with no `alt` is suspected; a 0 px svg sprite sheet with no role is inconclusive). An `area` takes the box of the image its map is drawn on; an `area` whose map no image uses, or whose image isn't rendered, is not rendered.
- **The 1.4.5 candidates** are shown images (not areas, which belong to an image judged itself) at least 16 by 8 px, with words in `alt` or a shape at least twice as wide as high. They are ordered by how many of the two reasons they have, then `alt` words, then size, then page order, and cut to 20. An image with neither reason (a square photo with no `alt`) isn't picked, to keep the screenshot pass small.
- **The rule id** `rule.images.text-alternative` follows the `kb/rules/<group>/<name>` folders. The rule card may rename it when it writes the rule.
- **The card 0 test** for the group (`wave2-facts.browser.test.ts`) now checks the group is read, in its own block.

## Checked

- Every fixture page (43), read only: the only images are fx-16's nine `aria-hidden` svg icons. The check gives no result on any page, no candidate is picked, and two runs give byte-identical facts and results.
- The fixture harness gives byte-identical `results.json` and the same evidence files on main and on this branch for fx-01, fx-16 and fx-36 (the largest page). The check isn't in `CHECKS`, so the suite still scores against `benchmarks/m4/` with no regression.
- Added time, median of 25 reads at 1280 by 800: `readImages` takes 1.6 ms on fx-01 (`readViewFacts` 32 ms) and 1.5 ms on fx-36 (43 ms). On a built page with 500 images in links, at the cap of 200, it takes 48 ms.

## Limits

- Only the top document and its open shadow roots are read, like the rest of the view facts. An image in a frame, or a CSS background image, isn't seen.
- The `alt` word count splits on spaces, so text in a script with no spaces between words counts as one word. It only orders candidates.
- Whether an alternative is equivalent, whether an image is text, and whether an unmarked svg or canvas is decorative wait for the model and screenshot passes.
