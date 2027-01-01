# A word an icon font draws is never a control's visible label for 2.5.3

Date: 2027-01-01 · Status: Agent-decided (pm, card #294, a blocking bug of card #201 / PR #291 found in its round-1 review). The detection and the new flag are the engineer's choices (engineer, #294).

**Decision.** The control-facts probe (`packages/capture/src/controls.ts`) leaves out of a control's visible label any text node that is a word an icon font draws as a picture, and marks the label `icon: true` (`VisibleLabelFacts.icon`, optional), with `textWithIcons`, the label's text with the icons' words left in place. The 2.5.3 check (`labelVerdict`, `packages/judgment/src/checks/label-in-name.ts`) then passes a control with an icon and text when its name holds the text alone, confirms a failure only when its name holds neither the text nor `textWithIcons`, and gives a control whose only label is an icon no pass and no failure, only the page's one inconclusive ("its label is an icon-font glyph, which may be a picture of text").

Before this, `<button aria-label="Open menu"><span class="material-icons" aria-hidden="true">more_vert</span></button>` was a confirmed failure on "more_vert", which the user never sees. So was a `delete` icon before the text "Delete" in a button named "Delete file", on "delete Delete".

## How an icon's word is found

A text node is an icon's word when its text (trimmed) has no space and at least two characters, and either:

- **It is drawn as one glyph.** It is written in ASCII letters, digits, `_` and `-` (as ligature icon names are), it is at most 1.5 em wide, and its characters, each measured on its own in the same font on a canvas that is never attached to the page, add up to a width more than a quarter larger or a fifth smaller than the width it is laid out at. The width is the word's own, without the spaces around it in its text node, a transform's scale or letter spacing, and the canvas gets the element's `font-variant-caps` (small caps, all small caps, petite caps, unicase, titling caps). A word in any other script, or an emoji, is never tried by width: shaping (Arabic joins such as lam-alef, Devanagari and Bengali conjuncts, emoji flag and ZWJ sequences) draws real text much narrower than its characters one by one, so it can't tell an icon there. An icon font draws the word as one picture about 1 em wide, a fraction of its letters' width. In real text the whole word and its letters one by one are within a few per cent of each other (kerning, `fi` ligatures), in any font. This finds any ligature icon font once it is loaded, whatever its name or class.
- **Or it is an icon name in a known icon font.** It is lower case letters, digits and `_` only (how ligature icon names are written), and it is in a `mat-icon` element, under a class `material-icons…` or `material-symbols…` up to the label's root, or in a font family whose first name starts with "Material Icons" or "Material Symbols". This is what holds when the icon font isn't loaded (yet, or at all), when the word is laid out as plain letters and no width can tell it. These are names of public icon libraries, not of any site.

**Why both.** The card asks for the same facts with and without the font loaded. The width test alone can't see an unloaded font, and the names alone would miss other ligature icon fonts. Checking for `font-feature-settings: "liga"` was left out. Some sites turn ligatures on for all their text, so the setting would turn every one-word button into an icon and lose real findings. Common ligatures are on by default anyway, so `font-variant-ligatures` tells nothing.

## Why a new flag, not `image`

The card proposed the existing `image` flag. But a label that holds an image makes a mismatch inconclusive ("may be an image of text"), so a button named "Remove file" that shows an icon and "Delete" would lose a real finding, against the card's own criterion that a mismatch next to an icon still fails. So the probe sets `icon` and leaves `image` alone. The field is optional: facts read before it, and labels with no icon, have no `icon` key, and the check reads them as before.

## Why a failure needs the text with the icons in place too

The probe can take a real word for an icon: a word under a Material class, or an ASCII word the width test misreads (a font feature such as `"smcp"` in a font that has it changes the laid-out width and the canvas can't copy it). The check matches the label's words in order, so a word dropped from the middle of a label ("Buy the PDF guide" read as "Buy the guide") would break a match and turn a pass into a false confirmed failure. So a failure is confirmed only when the mismatch holds with the icons' words counted as text too. When the name holds only `textWithIcons`, or the facts have `icon` but no `textWithIcons`, the control is inconclusive. `textWithIcons` is scrubbed like `text` and cut at a word end at the same 200-character limit, so what is kept is whole words and a name holding the full text holds it too. The card's cases hold: "Remove file" with `delete` and "Delete" fails (neither "Delete" nor "delete Delete" is in the name), and "Delete file" passes.

## Why an icon-only control is inconclusive

The probe doesn't see the glyph, only that a word was turned into a picture. An icon font can draw letters or a word (a text-format icon, a logo), and 2.5.3 applies to a picture of text. So the probe can't tell "no text label, nothing to check" (like an SVG icon without a title, which gives no verdict) from "a picture of text the name must contain". Under the core invariant that is inconclusive, never a pass or a failure.

## Limits

- A ligature icon font other than the Material ones, not loaded and without those class names, is read as text: nothing on the page tells it from a word. Once it loads, the width test finds it.
- A short ASCII word of real text that the page lays out at a width its font on a canvas doesn't give (a `font-feature-settings` the canvas can't carry, such as `"smcp"` in a font that has it, or a variable font's width axis) can still read as an icon. On its own, such a word makes the control inconclusive instead of a failure or no verdict; next to other text, the control passes when the name holds the rest, and it is never a confirmed failure that counting the word would undo.
- The test over every script, emoji and caps variant (`controls.browser.test.ts`) runs in the test machine's sans-serif, serif and monospace fonts, alone and between two words.
- Icons from SVG sprites or CSS `content` are out of scope: they already set `image` or `generated`.
- A read-only run over every fixture page, main's and PR #291's (73 pages, 677 control verdicts), gave the same verdicts before and after, including #291's one confirmed 2.5.3 failure (first round of PR #296; the second round only reads fewer words as icons and confirms fewer failures where `icon` is set).
