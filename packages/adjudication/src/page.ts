// Renders adjudicate.html, the page a reviewer judges the issue set on (feature #26, designer's UX
// spec "Screen 1"). One self-contained file: inline CSS, images as data URLs, no requests. Every value
// is escaped, because the text comes from the tested page and from the vendor's list.
//
// Blind by construction: the page is built from the neutral issues only (collect.ts), never from the
// key, so no source, rule, verdict, finding id or file name can reach it. Both sources go through the
// same functions, so they render the same fields with the same markup.
//
// The buttons' behaviour (saving, restoring, exporting and loading) is the page script
// (page-script.ts, card #65), inlined at the end of the body and allowed by its hash.

import { createHash } from "node:crypto";
import { pageScript } from "./page-script.ts";
import type { Issue } from "./schema.ts";

export const PAGE_FILE = "adjudicate.html";

export interface PageInput {
  setId: string;
  /** In page order (the key's order). */
  issues: Issue[];
  /** When the page was built; shown as a date in the header. */
  builtAt: Date;
  /** "review" (the default) or "tie-break": the same page, with the "Break {n} ties" heading. It never holds earlier judgments. */
  mode?: "review" | "tie-break";
}

export const CHOICE_TEXT = {
  real: { label: "Real issue", short: "Real", hint: "It fails the criterion as described." },
  not_real: { label: "Not a real issue (false positive)", short: "False positive", hint: "The page meets the criterion here, or the issue is wrong." },
  out_of_scope: { label: "Out of scope", short: "Out of scope", hint: "Not part of this review: outside the criteria or the tested flow." },
} as const;

export const NOSCRIPT_TEXT = "This page needs JavaScript to keep and export your judgments. Open it in Chrome, Edge, Firefox or Safari with JavaScript turned on.";
export const NOT_JUDGED = "Not judged";

/** The page script and its CSP source. The script is the same for every page, so its hash is too. */
export const PAGE_SCRIPT = pageScript({
  real: { label: CHOICE_TEXT.real.label, short: CHOICE_TEXT.real.short },
  not_real: { label: CHOICE_TEXT.not_real.label, short: CHOICE_TEXT.not_real.short },
  out_of_scope: { label: CHOICE_TEXT.out_of_scope.label, short: CHOICE_TEXT.out_of_scope.short },
});
const SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(PAGE_SCRIPT, "utf8").digest("base64")}'`;

const esc = (value: string | number): string =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

function criterionText(criterion: Issue["criteria"][number]): string {
  return `${criterion.id}${criterion.title ? ` ${criterion.title}` : ""}${criterion.level ? ` (level ${criterion.level})` : ""}`;
}

function field(label: string, values: string[]): string {
  return `<dt>${esc(label)}</dt>${values.map((value) => `<dd>${value}</dd>`).join("")}`;
}

function evidence(issue: Issue, k: number): string[] {
  const { images, text } = issue.evidence;
  const figures = images.map((image, index) => {
    const words = `Screenshot ${index + 1} of ${images.length} for issue ${k}${image.caption ? `: ${image.caption}` : ""}`;
    // The caption repeats the alt text for sighted readers; it is hidden from the tree so a screen reader says it once.
    return `<figure><img src="${esc(image.dataUrl)}" alt="${esc(words)}"><figcaption aria-hidden="true">${esc(words)}</figcaption></figure>`;
  });
  const regions = text.map((item, index) => {
    const label = text.length === 1 ? `Text evidence for issue ${k}` : `Text evidence ${index + 1} of ${text.length} for issue ${k}`;
    return `<pre tabindex="0" role="region" aria-label="${esc(label)}">${esc(item)}</pre>`;
  });
  return [...figures, ...regions];
}

/** The `dl` of one issue: only these fields, in this order. A missing optional field is left out. */
function fields(issue: Issue, k: number): string {
  const where = [esc(issue.where.page), ...(issue.where.element ? [`Element: ${esc(issue.where.element)}`] : [])];
  const shown = evidence(issue, k);
  return [
    field(plural(issue.criteria.length, "WCAG criterion", "WCAG criteria"), issue.criteria.map((item) => esc(criterionText(item)))),
    field("Where", where),
    field("Expected", [esc(issue.expected)]),
    field("Observed", [esc(issue.observed)]),
    ...(issue.steps ? [field("Steps to reproduce", [`<ol>${issue.steps.map((step) => `<li>${esc(step)}</li>`).join("")}</ol>`])] : []),
    ...(shown.length > 0 ? [field("Evidence", [shown.join("")])] : []),
  ].join("");
}

function judgment(issue: Issue, k: number): string {
  const choices = (Object.keys(CHOICE_TEXT) as (keyof typeof CHOICE_TEXT)[]).map((choice) => {
    const id = `${issue.id}-${choice}`;
    const { label, hint } = CHOICE_TEXT[choice];
    return `<div class="choice"><input type="radio" id="${id}" name="choice-${issue.id}" value="${choice}" aria-describedby="${id}-hint"><label for="${id}">${esc(label)}</label><span class="hint" id="${id}-hint">${esc(hint)}</span></div>`;
  });
  return `<fieldset class="judgment"><legend>Your judgment of issue ${k}</legend><div class="message" id="${issue.id}-choice-error"></div>${choices.join("")}</fieldset>
<label class="field-label" for="${issue.id}-note">Note (optional)</label>
<textarea id="${issue.id}-note" name="note-${issue.id}" rows="3" maxlength="2000" aria-describedby="${issue.id}-note-hint"></textarea>
<p class="hint after-field" id="${issue.id}-note-hint">For example why, or what you checked. Up to 2,000 characters.</p>
<button type="button" class="primary save" data-issue="${issue.id}">Save judgment</button>
<div class="message" id="${issue.id}-saved"></div>`;
}

function article(issue: Issue, k: number, n: number): string {
  return `<article class="issue" id="issue-${issue.id}" aria-labelledby="${issue.id}">
<p class="muted" aria-hidden="true">Issue ${k} of ${n}</p>
<h2 id="${issue.id}" tabindex="-1"><span class="visually-hidden">Issue ${k} of ${n}: </span>${esc(issue.title)}</h2>
<p class="pill" id="${issue.id}-status"><span aria-hidden="true">○ </span>${NOT_JUDGED}</p>
<dl>${fields(issue, k)}</dl>
${judgment(issue, k)}
</article>`;
}

function progress(issues: Issue[]): string {
  const n = issues.length;
  const rows = issues.map(
    (issue, index) => `<li><a href="#${issue.id}"><span class="row-title">${index + 1}. ${esc(issue.title)}</span> <span class="row-status" id="${issue.id}-row-status">${NOT_JUDGED}</span></a></li>`,
  );
  return `<aside aria-label="Progress and issues">
<div class="panel">
<p class="count"><span id="done-count">0</span> of ${n} judged</p>
<div class="bar" aria-hidden="true"><div class="fill" id="progress-fill"></div></div>
<p class="muted" id="open-count">${n} not judged</p>
<a class="button secondary" id="next-open" href="#${issues[0]!.id}">Go to the next issue not judged</a>
<p class="storage" id="storage-line"><span aria-hidden="true">ⓘ </span>Your judgments are kept in this browser on this device. Export your file when you finish.</p>
</div>
<details class="disclosure" open><summary>How this review works</summary>
<ol>
<li>Read each issue and its evidence. You aren't told who reported it, and the order is random.</li>
<li>Choose one judgment and press Save judgment. A note is optional.</li>
<li>When every issue is judged, export your file and send it back to the person who sent you this page.</li>
</ol>
</details>
<details class="disclosure" id="issue-list"><summary>All ${n} issues</summary>
<nav aria-label="Issues"><ol class="issue-list">${rows.join("")}</ol></nav>
</details>
</aside>`;
}

function exportSection(n: number): string {
  return `<section class="export" aria-labelledby="export-title">
<h2 id="export-title" tabindex="-1">Export your judgments</h2>
<p class="hint">You can export when all ${n} issues are judged. The file holds your judgments and notes, nothing else.</p>
<div id="export-errors"></div>
<div class="message" id="reviewer-name-error"></div>
<label class="field-label" for="reviewer-name">Your name</label>
<input type="text" id="reviewer-name" name="reviewer-name" autocomplete="name" aria-describedby="reviewer-name-hint">
<p class="hint after-field" id="reviewer-name-hint">It goes in the file, so whoever collects the files knows whose it is.</p>
<button type="button" class="primary wide" id="export-button">Export my judgments</button>
<div class="message" id="export-done"></div>
<details class="disclosure"><summary>Continue from a file you exported</summary>
<label class="field-label" for="load-file">Choose your judgments file</label>
<input type="file" id="load-file" name="load-file" accept=".json,application/json" aria-describedby="load-file-hint">
<p class="hint after-field" id="load-file-hint">Use this on another device, or to change a judgment after you exported. It replaces the judgments in this browser.</p>
<button type="button" class="secondary" id="load-button">Load judgments</button>
<div class="message" id="load-message"></div>
</details>
</section>`;
}

// Colours from the designer's spec (#26, "Colour, type and targets"), each checked against WCAG 2.2 AA there.
const CSS = `
:root { color-scheme: light dark; --bg: #ffffff; --text: #1a1a1a; --muted: #4d4d4d; --border: #595959; --accent: #0b4a9e; --on-accent: #ffffff; --tint: #eef3fb; --ok: #1e6b34; --ok-bg: #edf6ef; --error: #b3261e; --error-bg: #fbeeed; --panel: #f2f2f2; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #121212; --text: #ececec; --muted: #b5b5b5; --border: #9a9a9a; --accent: #8ab4f8; --on-accent: #121212; --tint: #17233a; --ok: #7fd08f; --ok-bg: #14261a; --error: #f28b82; --error-bg: #2c1715; --panel: #1f1f1f; }
}
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); overflow-wrap: anywhere; }
.page { max-width: 46rem; margin: 0 auto; padding: 0 1rem 3rem; }
header { padding-top: 1.5rem; padding-bottom: 0.75rem; border-bottom: 2px solid var(--text); margin-bottom: 1.5rem; }
h1 { font-size: 1.6rem; margin: 0 0 0.25rem; line-height: 1.25; }
h2 { font-size: 1.25rem; margin: 0 0 0.75rem; line-height: 1.3; }
h1:focus, h2[tabindex="-1"]:focus, h3[tabindex="-1"]:focus { outline: none; }
p { margin: 0 0 0.75rem; }
.label, .muted, .hint { color: var(--muted); }
.label { font-size: 0.875rem; margin-bottom: 0.25rem; }
.hint { font-size: 0.9375rem; margin: 0 0 0.5rem; }
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.skip { position: absolute; left: 1rem; top: -10rem; z-index: 1; padding: 0.75rem 1rem; background: var(--bg); color: var(--accent); border: 2px solid var(--accent); border-radius: 8px; font-weight: 600; }
.skip:focus { top: 1rem; }
.noscript { border: 2px solid var(--error); background: var(--error-bg); border-radius: 8px; padding: 0.75rem 1rem; margin: 0.75rem 0 0; }
aside { margin-bottom: 1.5rem; }
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
.count { font-size: 1.25rem; font-weight: 700; margin-bottom: 0.5rem; }
.bar { height: 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); overflow: hidden; margin-bottom: 0.5rem; }
.fill { height: 100%; width: 0; background: var(--accent); }
.storage { font-size: 0.9375rem; margin: 0.75rem 0 0; }
.button, button { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0.5rem 1rem; border-radius: 8px; font: inherit; font-weight: 600; text-align: center; cursor: pointer; overflow-wrap: normal; }
.button { text-decoration: none; }
.primary { background: var(--accent); color: var(--on-accent); border: 2px solid var(--accent); }
.secondary { background: var(--bg); color: var(--accent); border: 2px solid var(--accent); }
.panel .button, .wide { display: flex; width: 100%; }
.wide { margin-bottom: 1rem; }
.disclosure { border: 1px solid var(--border); border-radius: 8px; padding: 0 1rem; margin-bottom: 1rem; }
.disclosure summary { min-height: 48px; display: flex; align-items: center; font-weight: 600; cursor: pointer; }
.disclosure summary::before { content: "▸"; margin-right: 0.5rem; }
.disclosure[open] summary::before { content: "▾"; }
.disclosure summary::-webkit-details-marker { display: none; }
.disclosure ol { margin: 0 0 1rem; padding-left: 1.5rem; }
.disclosure .issue-list { list-style: none; padding: 0; }
.issue-list li + li { border-top: 1px solid var(--border); }
.issue-list a { display: flex; justify-content: space-between; gap: 0.75rem; min-height: 48px; padding: 0.5rem 0; align-items: center; }
.row-status { flex: none; color: var(--muted); font-size: 0.9375rem; overflow-wrap: normal; }
.issue { border: 1px solid var(--border); border-radius: 8px; padding: 1rem; margin-bottom: 1.5rem; }
.issue > .muted { font-size: 0.875rem; margin-bottom: 0.25rem; }
.pill { display: inline-block; border: 2px dashed var(--muted); border-radius: 999px; padding: 0.125rem 0.75rem; font-weight: 600; }
dl { margin: 0 0 1rem; }
dt { font-weight: 700; margin-top: 0.75rem; }
dd { margin: 0; }
dd ol { margin: 0.25rem 0 0; padding-left: 1.5rem; }
figure { margin: 0.5rem 0; }
img { display: block; max-width: 100%; height: auto; border: 1px solid var(--border); }
figcaption { font-size: 0.9375rem; color: var(--muted); margin-top: 0.25rem; }
pre { max-height: 14rem; overflow: auto; margin: 0.5rem 0; padding: 0.75rem; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; font: 0.9375rem/1.45 ui-monospace, Menlo, Consolas, monospace; white-space: pre; overflow-wrap: normal; }
fieldset { border: 0; margin: 0 0 1rem; padding: 0; min-width: 0; }
legend { font-weight: 700; font-size: 1.0625rem; margin-bottom: 0.5rem; padding: 0; }
.choice { position: relative; display: grid; grid-template-columns: auto 1fr; column-gap: 0.75rem; align-items: start; min-height: 56px; padding: 0.75rem; margin-bottom: 0.5rem; border: 2px solid var(--border); border-radius: 8px; }
.choice input { position: relative; z-index: 1; width: 1.25rem; height: 1.25rem; margin: 0.125rem 0 0; accent-color: var(--accent); }
.choice label { font-weight: 600; cursor: pointer; }
.choice label::after { content: ""; position: absolute; inset: 0; }
.choice .hint { grid-column: 2; margin: 0; }
.choice:has(:checked) { border-color: var(--accent); background: var(--tint); }
.choice:has(:focus-visible) { border-color: var(--accent); }
.field-label { display: block; font-weight: 700; margin-bottom: 0.25rem; }
textarea, input[type="text"] { display: block; width: 100%; min-height: 48px; padding: 0.5rem 0.75rem; margin-bottom: 0.375rem; font: inherit; color: var(--text); background: var(--bg); border: 2px solid var(--border); border-radius: 8px; }
input[type="file"] { display: block; max-width: 100%; min-height: 48px; margin-bottom: 0.375rem; font: inherit; }
.after-field { margin-bottom: 1rem; }
.message:empty { display: none; }
.message { margin: 0 0 1rem; }
.message p { margin: 0.5rem 0 0; }
.message.ok { color: var(--ok); font-weight: 600; }
.message.error { color: var(--error); font-weight: 600; }
.message a, .error-box a { display: inline-flex; align-items: center; min-height: 44px; }
.pill.judged { border-style: solid; border-color: var(--ok); background: var(--ok-bg); color: var(--ok); }
.storage.warning { border: 2px solid var(--error); background: var(--error-bg); border-radius: 8px; padding: 0.75rem; }
.error-box { border: 2px solid var(--error); background: var(--error-bg); border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
.error-box h3 { font-size: 1.125rem; margin: 0 0 0.5rem; }
.error-box ul { margin: 0; padding-left: 1.25rem; }
input[aria-invalid="true"] { border-color: var(--error); }
.export { border-top: 2px solid var(--text); padding-top: 1.25rem; }
@media (min-width: 64rem) {
  .page { max-width: 68rem; display: grid; grid-template-columns: 19rem minmax(0, 46rem); column-gap: 2.5rem; align-items: start; }
  header { grid-column: 1 / -1; }
  aside { grid-column: 1; position: sticky; top: 1rem; max-height: calc(100vh - 2rem); overflow: auto; }
  main { grid-column: 2; }
  .wide { width: auto; }
}
@media (forced-colors: active) {
  .panel, .disclosure, .issue, .choice, .pill, .pill.judged, pre, textarea, input[type="text"], .noscript, .bar, img, .storage.warning, .error-box, input[aria-invalid="true"] { border-color: CanvasText; }
  .fill { background: Highlight; forced-color-adjust: none; }
  .choice:has(:checked) { border-color: Highlight; }
  .primary, .secondary { border-color: ButtonText; }
}
`;

/** The date in the header, in words and in UTC so a rebuild anywhere reads the same: "28 December 2026". */
function dateWords(date: Date): string {
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * The page. Deterministic: the same input gives the same bytes. Throws for an empty set, which
 * `build` refuses before it gets here.
 */
export function renderPage(input: PageInput): string {
  const { setId, issues, builtAt } = input;
  const n = issues.length;
  if (n === 0) throw new Error("renderPage needs at least one issue");
  const tieBreak = input.mode === "tie-break";
  const heading = tieBreak ? `Break ${n} ${plural(n, "tie", "ties")}` : `Review ${n} accessibility ${plural(n, "issue", "issues")}`;
  const intro = tieBreak ? `<p>Two reviewers judged these issues differently. You don't see their judgments.</p>` : "";
  // data-round gives the tie-break page its own localStorage entry (page-script.ts): in a browser
  // that held the first page, it neither restores those judgments nor writes over them.
  // No request can leave the page: images are data URLs, and the policy forbids everything else.
  // The page script runs because script-src names its hash; no other script can.
  const policy = `default-src 'none'; script-src ${SCRIPT_SOURCE}; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Blind review: ${n} accessibility ${plural(n, "issue", "issues")}, 0 judged</title>
<style>${CSS}</style>
</head>
<body data-set="${esc(setId)}"${tieBreak ? ` data-round="tie-break"` : ""}>
<a class="skip" id="skip-link" href="#${issues[0]!.id}">Skip to the next issue not judged</a>
<div class="page">
<header>
<p class="label">Ally AI · Blind review</p>
<h1>${esc(heading)}</h1>
<p class="muted">Set ${esc(setId)} · built ${esc(dateWords(builtAt))}</p>
${intro}<noscript><p class="noscript">${esc(NOSCRIPT_TEXT)}</p></noscript>
</header>
${progress(issues)}
<main>
${issues.map((issue, index) => article(issue, index + 1, n)).join("\n")}
${exportSection(n)}
</main>
</div>
<div class="visually-hidden" role="status" id="announcer"></div>
<script>${PAGE_SCRIPT}</script>
</body>
</html>
`;
}
