// Renders approve.html, the page a person approves a proposal on (#200; #68, Card 8, the designer's
// UX spec on #68). One self-contained file built from proposal.json: inline CSS, the screenshot as a
// data: image, one inline script allowed by its hash, and no request. Every value is escaped: the
// URL, accessible names, candidates' excerpts and the issues come from the tested page or from
// discovery, and are data here, never markup.
//
// A plan proposal gets the match question, the flows, the candidates and the export of answers.json
// (page-script.ts). A question or reason proposal gets the same frame with no form and no export:
// `approve` refuses both, so the page says why and shows the `run` command that writes the
// "not tested" report.
//
// The copy is fixed here and keyed by closed vocabularies (scenarios, probes, risk classes, view
// facts, input purposes, question reasons, reason codes), so nothing on the page is specific to a
// product. Kind names come from a small table keyed by the seed pattern ids; any other id is shown
// as itself (decision #200).

import { createHash } from "node:crypto";
import { CONFIDENCE_MARGIN, CONFIDENCE_THRESHOLD, type DiscoveryReasonCode, type PatternScore, type QuestionReason, type SkippedIntent } from "@vedilo/discovery";
import type { PatternSignal, ViewFact } from "@vedilo/kb";
import { riskRank, type PlanFlow, type PlanStep, type RiskClass, type Scenario } from "@vedilo/shared";
import { MAX_ANSWER_TEXT, MAX_MISSING_FLOWS } from "./limits.ts";
import { pageScript } from "./page-script.ts";
import type { Proposal } from "./plan.ts";

export const PAGE_FILE = "approve.html";

export interface PageInput {
  proposal: Proposal;
  /** The screenshot.png of the run folder, embedded as a data: image. */
  screenshot?: Buffer;
  /** The run folder's absolute path, for the commands the page shows. */
  dir: string;
}

export const PAGE_SCRIPT = pageScript();
export const SCRIPT_SOURCE = `'sha256-${createHash("sha256").update(PAGE_SCRIPT, "utf8").digest("base64")}'`;
/** Decision 0034's policy; a plan page adds its script by hash. */
const POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

export const TITLES = { plan: "Approve the tests for this view", none: "No tests to approve for this view" } as const;
export const NOSCRIPT_TEXT = "This page needs JavaScript to export your answers. Open it in Chrome, Edge, Firefox or Safari with JavaScript turned on. You can still read the plan below.";
export const NO_CANDIDATES = "Vedilo found nothing visible that is missing from the tree.";
const NAME_LIMIT = 80;

export const esc = (value: string | number): string =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);
const percent = (confidence: number) => Math.round(confidence * 100);
const cut = (text: string) => (text.length > NAME_LIMIT ? `${text.slice(0, NAME_LIMIT)}…` : text);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A word as a POSIX shell reads it: as is when only A-Za-z0-9/._-, else in single quotes. The page script quotes the same way. */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9/._-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;
}
export const runCommand = (dir: string) => `npm run discover -- run --dir ${shellWord(dir)}`;
/** A command as HTML, with each option kept on one line, as the page script does: a browser may break after a hyphen. */
const commandHtml = (text: string) => text.split(/(--(?:[a-z]+=?)?)/).map((part) => (part.startsWith("--") ? `<span class="nobreak">${esc(part)}</span>` : esc(part))).join("");

// ----- kinds ---------------------------------------------------------------------------------

/** Kind names of the two seed pattern ids (PM question 3 of the spec: no `title` in pattern entries yet). */
export const KIND_NAMES: Readonly<Record<string, string>> = { "pattern.forms.signup": "sign-up form", "pattern.forms.login": "login form" };

interface Kind {
  /** "A sign-up form", or the id as code. */
  heading: string;
  /** "Is this a sign-up form?" or "Does this view match <id>?" */
  question: string;
  yes: string;
  /** "a sign-up form", or the id as code, after "fits". */
  fits: string;
  /** "sign-up form", or the id, before "pattern". */
  pattern: string;
}

const article = (noun: string) => (/^[aeiou]/i.test(noun) ? `an ${noun}` : `a ${noun}`);

/** The words for a pattern id, as HTML (an unknown id is escaped inside `code`). */
function kindOf(id: string): Kind {
  const name = KIND_NAMES[id];
  if (name) return { heading: esc(capital(article(name))), question: esc(`Is this ${article(name)}?`), yes: esc(`Yes, it's ${article(name)}`), fits: esc(article(name)), pattern: esc(name) };
  const code = `<code>${esc(id)}</code>`;
  return { heading: code, question: `Does this view match ${code}?`, yes: `Yes, it matches ${code}`, fits: code, pattern: code };
}

// ----- signals -------------------------------------------------------------------------------

export const PURPOSE_WORDS: Readonly<Record<string, string>> = {
  "new-password": "A field for a new password",
  "current-password": "A field for the current password",
  email: "A field for an email address",
  "one-time-code": "A field for a one-time code",
};

export const FACT_WORDS: Readonly<Record<ViewFact, string>> = {
  "has-fields": "Form fields",
  "has-submit": "A submit button",
  "has-auth-field": "A password or one-time code field",
  "has-dialog-opener": "A button that may open a dialog",
  "has-role-exposed-candidate": "An element that looks like a control but doesn't say it is one",
};

export function signalWords(signal: PatternSignal): string {
  if ("fact" in signal) return FACT_WORDS[signal.fact] ?? signal.fact;
  if ("purpose" in signal) return PURPOSE_WORDS[signal.purpose] ?? `A field for ${signal.purpose.replace(/-/g, " ")}`;
  const { min, max } = signal.fields;
  if (min !== undefined && max !== undefined) return `${min} to ${max} fields`;
  if (min !== undefined) return `${min} or more fields`;
  if (max !== undefined) return `${max} fields or fewer`;
  return "Any number of fields";
}

function signalLine(signal: PatternSignal): string {
  return signal.weight < 0
    ? `<li><span aria-hidden="true">✗ </span>${esc(signalWords(signal))} (counts against)</li>`
    : `<li><span aria-hidden="true">✓ </span>${esc(signalWords(signal))}</li>`;
}

// ----- flows ---------------------------------------------------------------------------------

interface FlowCopy {
  title: string;
  description: string;
  tag: string;
  /** Amber: the flow submits, may change the page or carries a stricter class. */
  warn: boolean;
  group: "read" | "form" | "single";
}

const SCENARIO_COPY: Readonly<Record<Scenario, { title: string; description: string }>> = {
  "initial-state": { title: "Read the page as it loads", description: "Reads names, labels, headings and reading order, as a screen reader does." },
  "keyboard-traversal": { title: "Move through the page with Tab", description: "Presses Tab and Shift+Tab until focus comes back round. Checks focus is visible, in order and never hidden." },
  "fill-form": { title: "Fill every field by keyboard", description: "Types a value into each field, and tries pasting into password and code fields." },
  "empty-submit": { title: "Submit the form empty", description: "Presses the submit button with every field empty, then checks the errors are in text, tied to their fields and announced." },
  "invalid-submit": { title: "Submit wrong values", description: "Types values in the wrong format, such as an email with no @, submits, and checks the errors." },
  "valid-submit": {
    title: "Complete the form",
    description: "Types valid values and submits. If a next step appears, fills it in too, until the form stops asking. On a real site this can create an account.",
  },
  "open-dialog": { title: "Open a dialog and leave by keyboard", description: "Presses the button. If a dialog opens, checks that the keyboard can leave it." },
  "next-step": { title: "Fill in the form's next step", description: "Fills in and submits each next step the form shows." },
};

const FORM_SCENARIOS: readonly Scenario[] = ["fill-form", "empty-submit", "invalid-submit", "valid-submit"];

const allSteps = (flow: PlanFlow): PlanStep[] => [...flow.steps, ...(flow.onNewView ?? [])];
const usesProbe = (flow: PlanFlow, probe: string) => flow.steps.some((step) => step.action.type === "probe" && step.action.probe === probe);

/** The strictest risk class of a flow's steps. */
function strictestRisk(flow: PlanFlow): RiskClass {
  return allSteps(flow).reduce<RiskClass>((worst, step) => (riskRank(step.risk) > riskRank(worst) ? step.risk : worst), "read");
}

function targetName(flow: PlanFlow): string {
  const target = flow.steps.find((step) => step.target)?.target;
  return cut(target ? target.name || target.text || target.role : "");
}

const RISK_TAGS: Partial<Record<RiskClass, string>> = { read: "Reads only", type: "Types", submit: "Submits the form" };
const CHANGES_PAGE = "May change the page";

export function flowCopy(flow: PlanFlow): FlowCopy {
  const risk = strictestRisk(flow);
  const tagFor = (pageChange: boolean): Pick<FlowCopy, "tag" | "warn"> => {
    const plain = RISK_TAGS[risk];
    if (plain === undefined) return { tag: `Changes the account: ${risk.replace(/_/g, " ")}`, warn: true };
    if (pageChange) return { tag: CHANGES_PAGE, warn: true };
    return { tag: plain, warn: risk === "submit" };
  };
  if (flow.scenario === "initial-state" && usesProbe(flow, "pointer-activation")) {
    return { title: `Click "${targetName(flow)}" with the mouse`, description: "It looks like a control but doesn't say it is one. Vedilo clicks it and records what changes.", ...tagFor(true), group: "single" };
  }
  if (flow.scenario === "open-dialog" && usesProbe(flow, "dialog-focus")) {
    return { title: `Open "${targetName(flow)}" and follow focus`, description: "Presses the button. If a dialog opens, checks where focus goes, then closes it with Escape.", ...tagFor(true), group: "single" };
  }
  if (flow.scenario === "open-dialog") {
    return { title: `Open "${targetName(flow)}" and leave by keyboard`, description: SCENARIO_COPY["open-dialog"].description, ...tagFor(true), group: "single" };
  }
  const copy = SCENARIO_COPY[flow.scenario];
  const targeted = flow.steps.some((step) => step.target);
  const group = FORM_SCENARIOS.includes(flow.scenario) ? "form" : targeted ? "single" : "read";
  return { title: copy.title, description: copy.description, ...tagFor(false), group };
}

/** The criteria a flow checks, without repeats, in order. */
export function flowCriteria(flow: PlanFlow): string[] {
  return [...new Set(allSteps(flow).flatMap((step) => step.expect.map((expectation) => expectation.wcag)))];
}

function flowRow(flow: PlanFlow, index: number): string {
  const id = `flow-${index + 1}`;
  const copy = flowCopy(flow);
  const criteria = flowCriteria(flow);
  const checks = criteria.length > 0 ? ` · Checks ${esc(criteria.join(", "))}` : "";
  return `<div class="row flow"><input type="checkbox" name="flow" id="${id}" value="${esc(flow.id)}" data-index="${index}" checked aria-describedby="${id}-desc ${id}-meta"><label for="${id}">${esc(copy.title)}</label><span class="hint" id="${id}-desc">${esc(copy.description)}</span><span class="meta" id="${id}-meta"><span class="tag${copy.warn ? " warn" : ""}">${esc(copy.tag)}</span>${checks}</span></div>`;
}

function flowGroups(flows: readonly PlanFlow[]): string {
  const indexed = flows.map((flow, index) => ({ flow, index, group: flowCopy(flow).group }));
  const groups: [FlowCopy["group"], string][] = [
    ["read", "Read the page (changes nothing)"],
    ["form", "Fill in and submit the form"],
    ["single", "Try single elements"],
  ];
  return groups
    .map(([group, legend]) => {
      const members = indexed.filter((item) => item.group === group);
      if (members.length === 0) return "";
      const named = group === "single" ? `${legend} (${members.length})` : legend;
      return `<fieldset class="flows"><legend>${esc(named)}</legend>${members.map((item) => flowRow(item.flow, item.index)).join("")}</fieldset>`;
    })
    .join("\n");
}

function rulesTable(flows: readonly PlanFlow[]): { rows: number; html: string } {
  const rows: string[] = [];
  for (const flow of flows) {
    const byRule = new Map<string, { id: string; version: number; wcag: string[] }>();
    for (const expectation of allSteps(flow).flatMap((step) => step.expect)) {
      const key = `${expectation.rule.id}@${expectation.rule.version}`;
      const entry = byRule.get(key) ?? { ...expectation.rule, wcag: [] };
      if (!entry.wcag.includes(expectation.wcag)) entry.wcag.push(expectation.wcag);
      byRule.set(key, entry);
    }
    const title = flowCopy(flow).title;
    for (const rule of byRule.values()) rows.push(`<tr><td>${esc(title)}</td><td><code>${esc(rule.id)}</code></td><td>${esc(rule.version)}</td><td>${esc(rule.wcag.join(", "))}</td></tr>`);
  }
  const html = `<details class="disclosure"><summary>Rules and versions behind these checks (${rows.length})</summary>
<div class="table-scroll" tabindex="0" role="region" aria-label="Rules and versions behind these checks"><table><thead><tr><th scope="col">Flow</th><th scope="col">Rule</th><th scope="col">Version</th><th scope="col">WCAG</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>
</details>`;
  return { rows: rows.length, html };
}

// ----- skipped intents -----------------------------------------------------------------------

export function skippedWhy(skip: SkippedIntent): string {
  if (skip.missing.length > 0) return `needs ${skip.missing.map((fact) => FACT_WORDS[fact].charAt(0).toLowerCase() + FACT_WORDS[fact].slice(1)).join(" and ")}, and this view has none`;
  if (skip.needsScenario) return `runs only as part of "${SCENARIO_COPY[skip.needsScenario].title}", which isn't planned`;
  if (skip.scenario === "open-dialog") return "Vedilo found no button on this view that it can tell apart from the others";
  return "Vedilo found nothing on this view to act on for it";
}

function skippedList(skipped: readonly SkippedIntent[], kind: Kind): string {
  const lines = [...new Set(skipped.map((skip) => `<li><strong>${esc(SCENARIO_COPY[skip.scenario].title)}</strong>: ${esc(skippedWhy(skip))}</li>`))];
  if (lines.length === 0) return "";
  return `<details class="disclosure"><summary>Not planned for this view (${lines.length})</summary>
<p class="hint">Flows the ${kind.pattern} pattern has that this view can't take, and why.</p>
<ul class="plain">${lines.join("")}</ul>
</details>`;
}

// ----- the view ------------------------------------------------------------------------------

/** The date in words and in UTC, so a rebuild anywhere reads the same: "29 December 2026". */
function dateWords(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

const round = (value: number) => Math.round(value);

function figure(proposal: Proposal, screenshot: Buffer | undefined): string {
  if (!screenshot) return "";
  const { width, height } = proposal.viewport;
  const m = proposal.candidates.length;
  const boxes = proposal.candidates
    .map((candidate, index) => ({ candidate, k: index + 1 }))
    .filter(({ candidate: { bounds } }) => bounds.x < width && bounds.y < height && bounds.x + bounds.width > 0 && bounds.y + bounds.height > 0)
    .map(({ candidate: { bounds }, k }) => {
      const left = Math.max(0, bounds.x);
      const top = Math.max(0, bounds.y);
      const pct = (value: number, of: number) => `${((100 * value) / of).toFixed(3)}%`;
      const style = `left:${pct(left, width)};top:${pct(top, height)};width:${pct(Math.min(bounds.x + bounds.width, width) - left, width)};height:${pct(Math.min(bounds.y + bounds.height, height) - top, height)}`;
      return `<span class="box" style="${style}"><span class="box-label">${k}</span></span>`;
    });
  const range = m === 1 ? "Box 1 marks" : `Boxes 1 to ${m} mark`;
  const inView = boxes.length === m ? "" : ` ${boxes.length} of the ${m} are in this part of the view.`;
  const alt = `Screenshot of the view as Vedilo captured it at ${width} by ${height}.${m > 0 ? ` ${range} what is visible but missing from the accessibility tree.${inView}` : ""}`;
  const listed = m === 1 ? "Box 1 is listed" : `Boxes 1 to ${m} are listed`;
  const caption = `The view as Vedilo captured it.${m > 0 ? ` ${listed} under "Seen on screen, missing from the tree".` : ""}`;
  return `<figure class="shot"><div class="shot-frame"><img src="data:image/png;base64,${screenshot.toString("base64")}" alt="${esc(alt)}" width="${width}" height="${height}">${boxes.length > 0 ? `<div class="boxes" aria-hidden="true">${boxes.join("")}</div>` : ""}</div><figcaption>${esc(caption)}</figcaption></figure>`;
}

function candidatesSection(proposal: Proposal): string {
  const { candidates } = proposal;
  const m = candidates.length;
  const body =
    m === 0
      ? `<p>${esc(NO_CANDIDATES)}</p>`
      : `<p class="hint">These are not findings. A screen reader may not reach them, so a person should look. Vedilo doesn't judge them in this run.</p>
<ol class="candidates">${candidates
          .map((candidate, index) => {
            const { width, height, x, y } = candidate.bounds;
            const where = `${round(width)} × ${round(height)} px at ${round(x)}, ${round(y)}.`;
            const what = candidate.text ? `Text "${esc(candidate.text)}", a <code>${esc(candidate.tag)}</code>, ${where}` : `A <code>${esc(candidate.tag)}</code> with no text, ${where}`;
            return `<li><span class="badge" aria-hidden="true">${index + 1}</span><span><span class="visually-hidden">Box ${index + 1}: </span>${what}</span></li>`;
          })
          .join("")}</ol>`;
  return `<section aria-labelledby="candidates-title" class="narrow">
<h2 id="candidates-title">Seen on screen, missing from the tree (${m})</h2>
${body}
</section>`;
}

function header(proposal: Proposal, title: string, extra = ""): string {
  const { url, takenAt, viewport } = proposal;
  return `<header>
<p class="label">Vedilo · Plan to approve</p>
<h1 tabindex="-1">${esc(title)}</h1>
<p class="muted">${esc(url)} · captured ${esc(dateWords(takenAt))} at ${esc(viewport.width)} × ${esc(viewport.height)}</p>
${extra}</header>`;
}

function htmlDocument(title: string, body: string, options: { script: boolean; dir: string }): string {
  const policy = options.script ? POLICY.replace("img-src", `script-src ${SCRIPT_SOURCE}; img-src`) : POLICY;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body data-dir="${esc(options.dir)}">
<div class="page">
${body}
</div>
<div class="visually-hidden" role="status" id="announcer"></div>
${options.script ? `<script>${PAGE_SCRIPT}</script>\n` : ""}</body>
</html>
`;
}

// ----- a plan proposal -----------------------------------------------------------------------

function planPage(proposal: Proposal & { discovery: { kind: "plan" } }, input: PageInput): string {
  const { discovery } = proposal;
  const kind = kindOf(discovery.pattern);
  const flows = discovery.plan.flows;
  const held = discovery.held ?? [];
  const version = discovery.patternVersion !== undefined ? `, version ${esc(discovery.patternVersion)}` : "";
  const table = rulesTable(flows);
  const panel = `<div class="panel">
<p class="label">Vedilo thinks this is</p>
<p class="kind">${kind.heading}</p>
<div class="bar" aria-hidden="true"><div class="fill" style="width:${percent(discovery.confidence)}%"></div></div>
<p><strong>${percent(discovery.confidence)}%</strong> match</p>
${held.length > 0 ? `<p>What Vedilo saw that fits ${kind.fits}:</p><ul class="plain signals">${held.map(signalLine).join("")}</ul>` : ""}
<p class="muted small">Vedilo needs ${percent(CONFIDENCE_THRESHOLD)}% or more, and ${percent(CONFIDENCE_MARGIN)} points ahead of any other kind. Pattern <code>${esc(discovery.pattern)}</code>${version}.</p>
</div>
<fieldset class="match"><legend id="match-legend">${kind.question}</legend>
<div class="message" id="match-error"></div>
<div class="row"><input type="radio" name="match" id="match-yes" value="yes" aria-describedby="match-yes-hint"><label for="match-yes">${kind.yes}</label><span class="hint" id="match-yes-hint">Vedilo runs the flows you keep below.</span></div>
<div class="row"><input type="radio" name="match" id="match-no" value="no" aria-describedby="match-no-hint"><label for="match-no">No, it's something else</label><span class="hint" id="match-no-hint">Vedilo approves nothing for this view and saves your answer for the team.</span></div>
</fieldset>`;

  const body = `${header(proposal, TITLES.plan, `<noscript><p class="noscript">${esc(NOSCRIPT_TEXT)}</p></noscript>\n`)}
<main>
<p class="narrow">Vedilo looked at this view and proposes the tests below. Nothing runs until you approve. Answer two questions, then export your answers. It takes about a minute.</p>
<section aria-labelledby="view-title">
<h2 id="view-title">The view</h2>
<div class="view-grid">
${figure(proposal, input.screenshot)}
<div class="side">
${panel}
</div>
</div>
</section>
<section aria-labelledby="no-title" id="no-section" class="narrow" hidden>
<h2 id="no-title">What is this view?</h2>
<p>Then Vedilo approves nothing for this view.</p>
<label class="field-label" for="goal">What is it, and what should be tested on it? (optional)</label>
<textarea id="goal" name="goal" rows="3" maxlength="${MAX_ANSWER_TEXT}" aria-describedby="goal-hint"></textarea>
<p class="hint after-field" id="goal-hint">For example "A login form: sign in with a wrong password". It's saved in this run's folder as a correction for the team.</p>
</section>
<section aria-labelledby="flows-title" id="flows-section" class="narrow">
<h2 id="flows-title">Flows Vedilo will run</h2>
<p class="hint">Each flow starts on a fresh copy of the page. Untick any flow you don't want. Vedilo checks only what its versioned rules define; it never makes up a check.</p>
<p class="count" id="flow-count">${flows.length} of ${flows.length} flows chosen</p>
<div class="message" id="flows-error"></div>
${flowGroups(flows)}
<label class="field-label" for="missing">Is a flow missing? (optional)</label>
<div class="message" id="missing-error"></div>
<textarea id="missing" name="missing" rows="3" aria-describedby="missing-hint" data-hint="missing-hint"></textarea>
<p class="hint after-field" id="missing-hint">One per line, up to ${MAX_MISSING_FLOWS}, for example "Sign up with an email that is already taken". Vedilo can't plan a flow from your words yet. It keeps them in this run's folder for the team.</p>
${skippedList(discovery.skipped, kind)}
${table.html}
</section>
${candidatesSection(proposal)}
<section aria-labelledby="export-title" class="export narrow">
<h2 id="export-title">Export your answers</h2>
<p class="hint">Your answers go in one file. Vedilo builds the final plan from it and runs only the flows you kept.</p>
<div id="export-errors"></div>
<label class="field-label" for="approver-name">Your name</label>
<div class="message" id="approver-name-error"></div>
<input type="text" id="approver-name" name="approver-name" autocomplete="name" aria-describedby="approver-name-hint" data-hint="approver-name-hint">
<p class="hint after-field" id="approver-name-hint">It goes in the approve command below, so the approval records who approved it.</p>
<button type="button" class="primary" id="export-button">Export my answers</button>
<div class="message" id="export-done"></div>
</section>
</main>`;
  return htmlDocument(TITLES.plan, body, { script: true, dir: input.dir });
}

// ----- a question or a reason ----------------------------------------------------------------

const QUESTION_REASONS: Readonly<Record<QuestionReason, (count: number) => string>> = {
  ambiguous: (count) => `${count > 2 ? `${count} kinds` : "Two kinds"} match almost equally, so Vedilo asks instead of guessing.`,
  "no-match": () => "No kind of view Vedilo knows matches well enough.",
  "not-a-form": () => "This view has no form fields, and Vedilo plans only form views so far.",
};

const REASON_CODES: Readonly<Record<DiscoveryReasonCode, string>> = {
  "unknown-rule": "A pattern names a rule Vedilo doesn't have, so its checks can't be set up.",
  // A reason proposal doesn't name the pattern it matched, so the kind isn't named here (decision #200).
  "no-flows": "The view matches a kind Vedilo knows, but none of its flows can be planned here.",
  "invalid-plan": "The plan built for this view didn't pass Vedilo's own checks.",
};

function scoreLine(score: PatternScore): string {
  const name = KIND_NAMES[score.pattern];
  return `<li>${name ? esc(capital(name)) : `<code>${esc(score.pattern)}</code>`}: ${percent(score.confidence)}% match</li>`;
}

function nonePage(proposal: Proposal, input: PageInput): string {
  const { discovery } = proposal;
  let intro: string;
  let box: string;
  if (discovery.kind === "question") {
    intro = "Vedilo couldn't tell what kind of view this is, so it proposes no tests. It asks instead of guessing.";
    const scores = discovery.reason === "not-a-form" ? [] : discovery.candidates;
    box = `<h3>Vedilo can't tell what kind of view this is</h3>
<p>${esc(QUESTION_REASONS[discovery.reason](discovery.candidates.length))}</p>
${scores.length > 0 ? `<ul class="plain">${scores.map(scoreLine).join("")}</ul>` : ""}
<p>Vedilo needs one kind at ${percent(CONFIDENCE_THRESHOLD)}% or more, and ${percent(CONFIDENCE_MARGIN)} points ahead of the next.</p>`;
  } else if (discovery.kind === "reason") {
    intro = "Vedilo has no tests to propose for this view, so there is nothing to approve. It says why instead of guessing.";
    const issues = discovery.issues;
    box = `<h3>Vedilo has no plan to propose for this view</h3>
<p>${esc(REASON_CODES[discovery.code] ?? discovery.reason)}</p>
${issues.length > 0 ? `<details class="disclosure"><summary>Why (${issues.length})</summary><ul class="plain issues">${issues.map((issue) => `<li>${esc(issue)}</li>`).join("")}</ul></details>` : ""}`;
  } else {
    throw new Error("nonePage needs a question or a reason proposal");
  }
  const body = `${header(proposal, TITLES.none)}
<main>
<p class="narrow">${esc(intro)}</p>
<div class="warn-box narrow" role="group" aria-labelledby="why-title">${box.replace("<h3>", `<h3 id="why-title">`)}</div>
<section aria-labelledby="now-title" class="narrow">
<h2 id="now-title">What happens now</h2>
<p>There is nothing to approve for this view. To record that it wasn't tested, run:</p>
<pre id="run-command">${commandHtml(runCommand(input.dir))}</pre>
<p>The report then lists every criterion Vedilo has a rule for as "not tested in this run", with the reason. It is not a pass: a person checks the view.</p>
</section>
<section aria-labelledby="view-title" class="narrow">
<h2 id="view-title">The view</h2>
${figure(proposal, input.screenshot)}
</section>
${candidatesSection(proposal)}
</main>`;
  return htmlDocument(TITLES.none, body, { script: false, dir: input.dir });
}

/** The page. Deterministic: the same input gives the same bytes. */
export function renderApprovalPage(input: PageInput): string {
  const { proposal } = input;
  if (proposal.discovery.kind === "plan") return planPage(proposal as Proposal & { discovery: { kind: "plan" } }, input);
  return nonePage(proposal, input);
}

// Tokens from the blind review page (#26, packages/adjudication/src/page.ts) and the designer's
// new ones on #68 ("Colour, type and targets"), each measured there against WCAG 2.2 AA.
const CSS = `
:root { color-scheme: light dark; --bg: #ffffff; --text: #1a1a1a; --muted: #4d4d4d; --border: #595959; --accent: #0b4a9e; --on-accent: #ffffff; --tint: #eef3fb; --ok: #1e6b34; --ok-bg: #edf6ef; --error: #b3261e; --error-bg: #fbeeed; --panel: #f2f2f2; --warn: #7a4a00; --warn-bg: #fdf3e1; --badge: #b3261e; --on-badge: #ffffff; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #121212; --text: #ececec; --muted: #b5b5b5; --border: #9a9a9a; --accent: #8ab4f8; --on-accent: #121212; --tint: #17233a; --ok: #7fd08f; --ok-bg: #14261a; --error: #f28b82; --error-bg: #2c1715; --panel: #1f1f1f; --warn: #f2c46d; --warn-bg: #2b2010; --badge: #f28b82; --on-badge: #121212; }
}
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); background: var(--bg); overflow-wrap: anywhere; }
.page { max-width: 46rem; margin: 0 auto; padding: 0 1rem 3rem; }
header { padding-top: 1.5rem; padding-bottom: 0.75rem; border-bottom: 2px solid var(--text); margin-bottom: 1.5rem; }
h1 { font-size: 1.6rem; margin: 0 0 0.25rem; line-height: 1.25; }
h2 { font-size: 1.25rem; margin: 1.75rem 0 0.75rem; line-height: 1.3; }
h3 { font-size: 1.0625rem; margin: 0 0 0.5rem; }
h1:focus, h3[tabindex="-1"]:focus { outline: none; }
p { margin: 0 0 0.75rem; }
code { font: 0.9375em ui-monospace, Menlo, Consolas, monospace; }
.label, .muted, .hint { color: var(--muted); }
.label { font-size: 0.875rem; margin-bottom: 0.25rem; }
.hint, .small { font-size: 0.9375rem; }
.hint { margin: 0 0 0.5rem; }
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%); white-space: nowrap; border: 0; }
.noscript { border: 2px solid var(--error); background: var(--error-bg); border-radius: 8px; padding: 0.75rem 1rem; margin: 0.75rem 0 0; }
.shot { margin: 0 0 1rem; min-width: 0; }
.shot-frame { position: relative; border: 1px solid var(--border); }
.shot img { display: block; width: 100%; height: auto; }
.boxes { position: absolute; inset: 0; }
.box { position: absolute; border: 2px solid #b3261e; box-shadow: 0 0 0 2px #ffffff; }
.box-label { position: absolute; left: -2px; top: -2px; min-width: 1.25rem; padding: 0 0.25rem; background: #b3261e; color: #ffffff; font-size: 0.875rem; font-weight: 700; line-height: 1.25rem; text-align: center; }
figcaption { font-size: 0.9375rem; color: var(--muted); margin-top: 0.25rem; }
.panel { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
.kind { font-size: 1.25rem; font-weight: 700; margin-bottom: 0.5rem; }
.bar { height: 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); overflow: hidden; margin-bottom: 0.5rem; }
.fill { height: 100%; background: var(--accent); }
.plain { list-style: none; margin: 0 0 0.75rem; padding: 0; }
.plain li { margin-bottom: 0.25rem; }
fieldset { border: 0; margin: 0 0 1rem; padding: 0; min-width: 0; }
legend { font-weight: 700; font-size: 1.0625rem; margin-bottom: 0.5rem; padding: 0; }
.row { position: relative; display: grid; grid-template-columns: auto 1fr; column-gap: 0.75rem; align-items: start; min-height: 56px; padding: 0.75rem; margin-bottom: 0.5rem; border: 2px solid var(--border); border-radius: 8px; }
.row input { position: relative; z-index: 1; width: 1.25rem; height: 1.25rem; margin: 0.125rem 0 0; accent-color: var(--accent); }
.row label { font-weight: 600; cursor: pointer; }
.row label::after { content: ""; position: absolute; inset: 0; }
.row .hint, .row .meta { grid-column: 2; margin: 0; }
.row .meta { font-size: 0.9375rem; }
.row:has(:focus-visible) { border-color: var(--accent); }
.match .row:has(:checked) { border-color: var(--accent); background: var(--tint); }
.flow:has(input:not(:checked)) { border-style: dashed; }
.flow:has(input:not(:checked)) label { text-decoration: line-through; }
.tag { font-weight: 600; }
.tag.warn { color: var(--warn); background: var(--warn-bg); border-radius: 4px; padding: 0 0.25rem; }
.count { font-weight: 700; }
.field-label { display: block; font-weight: 700; margin-bottom: 0.25rem; }
textarea, input[type="text"] { display: block; width: 100%; min-height: 48px; padding: 0.5rem 0.75rem; margin-bottom: 0.375rem; font: inherit; color: var(--text); background: var(--bg); border: 2px solid var(--border); border-radius: 8px; }
.after-field { margin-bottom: 1rem; }
.disclosure { border: 1px solid var(--border); border-radius: 8px; padding: 0 1rem; margin-bottom: 1rem; }
.disclosure summary { min-height: 48px; display: flex; align-items: center; font-weight: 600; cursor: pointer; }
.disclosure summary::before { content: "▸"; margin-right: 0.5rem; }
.disclosure[open] summary::before { content: "▾"; }
.disclosure summary::-webkit-details-marker { display: none; }
.disclosure[open] { padding-bottom: 0.5rem; }
.table-scroll { overflow-x: auto; margin-bottom: 0.5rem; }
table { border-collapse: collapse; min-width: 36rem; }
th, td { text-align: left; vertical-align: top; padding: 0.375rem 0.75rem 0.375rem 0; border-bottom: 1px solid var(--border); overflow-wrap: normal; }
.candidates { list-style: none; margin: 0; padding: 0; }
.candidates li { display: flex; gap: 0.75rem; align-items: start; border: 1px solid var(--border); border-radius: 8px; padding: 0.75rem; margin-bottom: 0.5rem; }
.badge { flex: none; min-width: 1.75rem; padding: 0 0.375rem; border-radius: 4px; background: var(--badge); color: var(--on-badge); font-weight: 700; text-align: center; }
button { display: flex; align-items: center; justify-content: center; width: 100%; min-height: 48px; padding: 0.5rem 1rem; border-radius: 8px; font: inherit; font-weight: 600; cursor: pointer; overflow-wrap: normal; margin-bottom: 1rem; }
.primary { background: var(--accent); color: var(--on-accent); border: 2px solid var(--accent); }
.message:empty { display: none; }
.message { margin: 0 0 0.75rem; }
.message p { margin: 0.25rem 0 0; }
.message.error { color: var(--error); font-weight: 600; }
.error-box { border: 2px solid var(--error); background: var(--error-bg); border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
.error-box ul { margin: 0; padding-left: 1.25rem; }
.error-box a { display: inline-flex; align-items: center; min-height: 44px; }
textarea[aria-invalid="true"], input[aria-invalid="true"] { border-color: var(--error); }
.done-box { border: 2px solid var(--ok); background: var(--ok-bg); border-radius: 8px; padding: 1rem; }
.done-box p { margin: 0 0 0.5rem; }
.nobreak { white-space: nowrap; }
.done-title { color: var(--ok); font-weight: 700; }
.warn-box { border: 2px solid var(--warn); background: var(--warn-bg); border-radius: 8px; padding: 1rem; margin-bottom: 1rem; }
.warn-box .disclosure { background: var(--bg); }
pre { margin: 0 0 0.75rem; padding: 0.75rem; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; font: 0.9375rem/1.45 ui-monospace, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: break-word; }
.export { border-top: 2px solid var(--text); padding-top: 0.25rem; margin-top: 2rem; }
@media (min-width: 64rem) {
  .page { max-width: 64rem; }
  .narrow { max-width: 46rem; }
  .view-grid { display: grid; grid-template-columns: minmax(0, 1fr) 22rem; column-gap: 2rem; align-items: start; }
  button { width: auto; }
}
@media (forced-colors: active) {
  .panel, .disclosure, .row, .candidates li, pre, textarea, input[type="text"], .noscript, .shot-frame, .error-box, .done-box, .warn-box, th, td, textarea[aria-invalid="true"], input[aria-invalid="true"] { border-color: CanvasText; }
  .bar { border-color: CanvasText; }
  .fill, .badge, .box-label { background: Highlight; color: HighlightText; forced-color-adjust: none; }
  .box { border-color: Highlight; box-shadow: none; forced-color-adjust: none; }
  .match .row:has(:checked) { border-color: Highlight; }
  .primary { border-color: ButtonText; }
}
`;
