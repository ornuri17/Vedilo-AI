// Renders report.json as one self-contained HTML file: inline CSS, no JavaScript, no external
// requests. It is built from the report and holds nothing the report doesn't. Every value is
// escaped, because a name, a detail or a path comes from the page that was tested.

import { MAX_FRAME_DEPTH, MAX_FRAMES } from "@vedilo/capture";
import { describeState, type FrameNotReadReason } from "@vedilo/shared";
import { ledgerSummary } from "./ledger.ts";
import type { Ledger, Report, ReportFinding, SiteReport, SiteReportFinding } from "./schema.ts";
import { SITE_FINDINGS_NOTE } from "./site.ts";

type Evidence = ReportFinding["evidence"][number];
type Criterion = ReportFinding["criteria"][number];

export const HTML_FILE = "report.html";
export const NO_MODEL_ANSWER = "No recorded model answer for this check.";
export const TEST_FAILURES_HEADING = "Test failures (the test was blocked, not a product issue)";
export const LEDGER_HEADING = "Criteria ledger";
export const FRAMES_HEADING = "Frames not judged";

/** Why a frame wasn't read, in words (decision 0051). */
export const FRAME_REASON_WORDS: Record<FrameNotReadReason, string> = {
  "load-failed": "Its page didn't load: the site refused to be shown in a frame, or the request failed.",
  "not-loaded": "Its page hadn't loaded yet when the page was read.",
  hidden: "Its frame element isn't in the accessibility tree.",
  "no-session": "It runs in another browser process, and Vedilo couldn't connect to it.",
  "read-failed": "Reading it failed.",
  "too-deep": `It is inside more than ${MAX_FRAME_DEPTH} levels of frames, deeper than Vedilo reads.`,
  "too-many": `The page has more than ${MAX_FRAMES} frames, more than Vedilo reads.`,
};

const esc = (value: string | number): string =>
  String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const VERDICT_WORDS = { confirmed_failure: "Confirmed failure", suspected_failure: "Suspected failure", inconclusive: "Inconclusive" } as const;
const STRENGTH_WORDS = { dom: "DOM (read from the page)", browser_interaction: "Browser interaction", human_reproduced: "Reproduced by a person", at_verified: "Verified with assistive technology" } as const;
const OUTCOME_WORDS = { pass: "Pass", confirmed_failure: "Confirmed", suspected_failure: "Suspected", inconclusive: "Inconclusive", not_tested: "Not tested" } as const;
const sentenceCase = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const words = (value: string) => value.replace(/_/g, " ");

function criterionText(c: Criterion): string {
  return `${c.id}${c.title ? ` ${c.title}` : ""}${c.level ? ` (level ${c.level})` : ""}`;
}

/** Relative path from report.html to an evidence file. Each segment is encoded; the key can't leave the folder. */
function evidencePath(base: string, fixture: string, ref: string): string {
  return [...(base ? base.split("/") : []), "evidence", fixture, ...ref.split("/")].map((part) => (part === ".." ? part : encodeURIComponent(part))).join("/");
}

function list(items: string[], empty: string): string {
  return items.length === 0 ? `<p>${esc(empty)}</p>` : `<ul>${items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
}

/** Where an evidence reference links to, from the HTML file. */
type EvidenceHref = (ref: string) => string;

function evidenceList(evidence: Evidence[], hrefOf: EvidenceHref, altFor: (item: Evidence) => string): string {
  if (evidence.length === 0) return "<p>No evidence files were cited.</p>";
  const items = evidence.map((item) => {
    if (!item.found) return `<li>${esc(sentenceCase(words(item.kind)))}: ${esc(item.note)}</li>`;
    const href = hrefOf(item.ref);
    const link = `<a href="${esc(href)}">${esc(sentenceCase(words(item.kind)))} file ${esc(item.ref)}</a>`;
    const image = item.kind === "screenshot" ? `<br><img src="${esc(href)}" alt="${esc(altFor(item))}" loading="lazy">` : "";
    return `<li>${link}${image}</li>`;
  });
  return `<ul class="evidence">${items.join("")}</ul>`;
}

function field(label: string, value: string): string {
  return `<dt>${esc(label)}</dt><dd>${value}</dd>`;
}

/** The reason shown for an inconclusive result. A cassette miss gets the fixed sentence, not the recording command. */
function observedText(finding: Pick<ReportFinding, "verdict" | "observed">): string {
  return finding.verdict === "inconclusive" && finding.observed.startsWith("No recorded model answer") ? NO_MODEL_ANSWER : finding.observed;
}

/**
 * One finding as an article. `where` are the rows that say where it was found (the fixture, or a
 * site finding's template and pages), shown after the rule; `level` is its heading's level.
 */
function findingBlock(finding: Omit<ReportFinding, "fixture">, anchor: string, label: string, where: string[], hrefOf: EvidenceHref, level = 3): string {
  const inconclusive = finding.verdict === "inconclusive";
  const alt = (item: Evidence) => `Screenshot for ${VERDICT_WORDS[finding.verdict].toLowerCase()} of ${finding.title}, rule ${finding.rule.id} version ${finding.rule.version}, flow ${finding.flowId} step ${finding.stepId}`;
  const element = finding.element
    ? `${esc(finding.element.role)} named “${esc(finding.element.name || "(no name)")}”<br>Tree path: <code>${esc(finding.element.treePath)}</code>${finding.element.text !== undefined ? `<br>Text: ${esc(finding.element.text)}` : ""}`
    : "The whole page (no single element)";
  const rows = [
    field("Verdict", `<span class="badge">${esc(VERDICT_WORDS[finding.verdict])}</span>`),
    field("Severity", `<span class="badge">${esc(sentenceCase(finding.severity))}</span>`),
    field("Evidence strength", esc(STRENGTH_WORDS[finding.evidenceStrength])),
    field("Confidence the rule applies", esc(`${Math.round(finding.confidence * 100)}%`)),
    field("WCAG criteria", `<ul>${finding.criteria.map((c) => `<li>${esc(criterionText(c))}</li>`).join("")}</ul>`),
    field("Rule", `<code>${esc(finding.rule.id)}</code>, version ${esc(finding.rule.version)}`),
    ...where,
    field("Flow and step", `${esc(finding.flowId)}, step ${esc(finding.stepId)}`),
    field("Element", element),
    field("Expected", esc(finding.expected)),
    field(inconclusive ? "Why it is inconclusive" : "Observed", esc(observedText(finding))),
    ...(finding.suggestedFix !== undefined ? [field("Suggested fix", esc(finding.suggestedFix))] : []),
    field("Assumptions", list(finding.assumptions, "None recorded.")),
    field("Limitations", list(finding.limitations, "None recorded.")),
    field("Evidence", evidenceList(finding.evidence, hrefOf, alt)),
  ];
  return `<article class="block" aria-labelledby="${anchor}-title"><h${level} id="${anchor}-title">${esc(label)}: ${esc(finding.title)}</h${level}><dl>${rows.join("")}</dl></article>`;
}

function table(caption: string, headers: string[], rows: string[][], rawCells = false, className?: string): string {
  const head = headers.map((header) => `<th scope="col">${esc(header)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((cell, index) => (index === 0 ? `<th scope="row">${rawCells ? cell : esc(cell)}</th>` : `<td>${rawCells ? cell : esc(cell)}</td>`)).join("")}</tr>`).join("");
  return `<table${className ? ` class="${className}"` : ""}><caption>${esc(caption)}</caption><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #1a1a1a; background: #ffffff; overflow-wrap: anywhere; }
header, main { max-width: 60rem; margin: 0 auto; padding: 0 1rem; }
header { padding-top: 1.5rem; padding-bottom: 0.5rem; border-bottom: 2px solid #1a1a1a; }
h1 { font-size: 1.75rem; margin: 0 0 0.5rem; }
h2 { font-size: 1.4rem; margin: 2rem 0 0.75rem; padding-top: 0.5rem; border-top: 1px solid #595959; }
h3 { font-size: 1.1rem; margin: 0 0 0.5rem; }
a { color: #0b4a9e; }
a:focus-visible { outline: 3px solid #0b4a9e; outline-offset: 2px; }
code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.9em; }
.standing, .note { color: #404040; }
.state { font-weight: 600; border-left: 6px solid #1a1a1a; padding: 0.5rem 0.75rem; background: #f2f2f2; }
.block { border: 1px solid #595959; border-radius: 4px; padding: 0.75rem 1rem; margin: 0 0 1rem; }
dl { margin: 0; }
dt { font-weight: 700; margin-top: 0.5rem; }
dd { margin: 0; }
dd ul { margin: 0; padding-left: 1.25rem; }
.badge { display: inline-block; border: 2px solid #1a1a1a; border-radius: 4px; padding: 0 0.4rem; font-weight: 600; background: #f2f2f2; }
img { display: block; max-width: 100%; height: auto; margin: 0.25rem 0; border: 1px solid #595959; }
table { width: 100%; border-collapse: collapse; margin: 0 0 1rem; table-layout: fixed; }
caption { text-align: left; font-weight: 600; padding: 0.25rem 0; }
th, td { border: 1px solid #595959; padding: 0.35rem 0.4rem; text-align: left; vertical-align: top; overflow-wrap: break-word; }
thead th { background: #e6e6e6; }
tbody th { font-weight: 600; background: #f7f7f7; }
.scroll { max-width: 100%; overflow-x: auto; margin: 0 0 1rem; border: 1px solid #595959; }
.scroll:focus-visible { outline: 3px solid #0b4a9e; outline-offset: 2px; }
.scroll table { margin: 0; min-width: 40rem; table-layout: auto; }
.ledger :is(th, td):is(:first-child, :nth-child(3)) { white-space: nowrap; }
`;

function summarySection(report: Report): string {
  const s = report.summary;
  const cost = s.cost.status === "recorded" ? `$${s.cost.value.usd.toFixed(2)}${s.cost.value.modelCalls !== undefined ? `, ${s.cost.value.modelCalls} model calls` : ""}` : "Not recorded";
  const duration = s.durationMs.status === "recorded" ? `${(s.durationMs.value / 1000).toFixed(1)} seconds` : "Not recorded";
  const rows = [
    field("Confirmed failures", esc(s.confirmed)),
    field("Suspected failures", esc(s.suspected)),
    field("Inconclusive results", esc(s.inconclusive)),
    field("Test failures (blocked, not product issues)", esc(s.testFailures)),
    field("Flows", esc(`${s.flowsCompleted} of ${s.flowsTotal} completed, ${s.flowsParked} parked, ${s.flowsTestFailure} ended in a test failure`)),
    field("Criteria tested", esc(report.ledger ? `${s.criteriaTested} of ${report.ledger.total} tested, ${s.criteriaNotTested} not tested in this run` : `${s.criteriaTested} tested, ${s.criteriaNotTested} not tested`)),
    ...(report.frames ? [field(FRAMES_HEADING, `${esc(report.frames.notJudged.length)} <a href="#frames">See the frames</a>.`)] : []),
    ...(report.ledger ? [field(LEDGER_HEADING, `${esc(ledgerSummary(report.ledger))} <a href="#ledger">See the criteria ledger</a>.`)] : []),
    field("Cost", esc(cost)),
    field("Duration", esc(duration)),
  ];
  const warned = report.warnings.length > 0 ? `<p>${esc(report.warnings.length)} input item${report.warnings.length === 1 ? " was" : "s were"} left out. See <a href="#warnings">the warnings under run details</a>.</p>` : "";
  return `<section aria-labelledby="summary"><h2 id="summary">Summary</h2><p class="state">${esc(report.stateMessage)}</p>${warned}<dl>${rows.join("")}</dl></section>`;
}

/** One test failure as an article. `unit` names what it happened on ("Fixture", "Page") and `at` which one. */
function testFailureBlock(failure: Omit<Report["testFailures"][number], "fixture">, index: number, unit: string, at: string, hrefOf: EvidenceHref): string {
  const alt = () => `Screenshot for the test failure ${words(failure.reason)} at flow ${failure.flowId} step ${failure.stepId} of ${unit.toLowerCase()} ${at}`;
  const rows = [
    field("Reason", esc(sentenceCase(words(failure.reason)))),
    field("Detail", esc(failure.detail)),
    field(unit, esc(at)),
    field("Flow and step", `${esc(failure.flowId)}, step ${esc(failure.stepId)}`),
    field("Evidence", evidenceList(failure.evidence, hrefOf, alt)),
  ];
  return `<article class="block" aria-labelledby="tf-${index}-title"><h3 id="tf-${index}-title">${esc(sentenceCase(words(failure.reason)))} at ${esc(failure.flowId)}, step ${esc(failure.stepId)}</h3><dl>${rows.join("")}</dl></article>`;
}

function coverageSection(report: Report, anchors: Map<string, { anchor: string; label: string }[]>): string {
  const rows = report.coverage.map((row) => {
    const o = row.outcomes;
    const counts = (Object.keys(OUTCOME_WORDS) as (keyof typeof OUTCOME_WORDS)[]).filter((key) => o[key] > 0).map((key) => `${OUTCOME_WORDS[key]} ${o[key]}`);
    const links = row.findingIds.flatMap((id) => (anchors.get(id) ?? []).map((target) => `<a href="#${target.anchor}">${esc(target.label)}</a>`));
    const rule = row.ruleId === null ? "No rule covers this criterion" : `<code>${esc(row.ruleId)}</code>`;
    const outcome = row.notTested ? "Not tested" : esc(counts.join(", "));
    const why = row.reasons?.length ? `<br>Why not tested: ${esc(row.reasons.join("; "))}` : "";
    return [`${esc(criterionText(row.criterion))}<br>${rule}`, `${outcome}${why}`, links.length === 0 ? "None" : links.join("<br>")];
  });
  return `<section aria-labelledby="coverage"><h2 id="coverage">Coverage</h2>${table("Coverage by WCAG criterion and rule", ["Criterion and rule", "Outcome", "Findings"], rows, true)}</section>`;
}

/** The frames a snapshot couldn't read: nothing inside them was judged. Never left out when there are any. */
function framesSection(frames: NonNullable<Report["frames"]>, unit: string): string {
  const read = `${frames.read === 1 ? "1 frame was" : `${frames.read} frames were`} read and judged with ${frames.read === 1 ? "its" : "their"} page.`;
  if (frames.notJudged.length === 0) return `<section aria-labelledby="frames"><h2 id="frames">${esc(FRAMES_HEADING)}</h2><p>None. ${esc(read)}</p></section>`;
  const rows = frames.notJudged.map((frame) => [frame.fixture, frame.url || "(no address)", FRAME_REASON_WORDS[frame.reason]]);
  return `<section aria-labelledby="frames"><h2 id="frames">${esc(FRAMES_HEADING)}</h2>
<p>${esc(read)} Nothing inside the frames below was judged, in at least one step: a person checks them. This is not a pass.</p>
${table("Frames not judged", [unit, "Frame", "Why it wasn't judged"], rows)}
</section>`;
}

/**
 * Where a ledger row was tested, in words. A settled or flagged-only row was always tested, so one
 * without the value comes from a report before decision 0057: "Not recorded", never "Not tested".
 */
function testedInCell(row: Ledger["rows"][number]): string {
  if (row.testedIn) return sentenceCase(row.testedIn.text);
  return row.status === "settled" || row.status === "flagged only" ? "Not recorded" : "Not tested";
}

/** Every criterion of the criteria list with its status in words, in a labelled region that scrolls on its own on a narrow screen. */
function ledgerSection(ledger: Ledger, siteNote = ""): string {
  const rows = ledger.rows.map((row) => {
    const reason = [
      esc(row.reason),
      ...(row.lookAt ? [`What to look at: ${esc(row.lookAt)}`] : []),
      ...(row.strongestVerdict === "suspected_failure" ? ["Strongest verdict: suspected"] : []),
    ].join("<br>");
    return [esc(row.id), esc(row.title), esc(row.level), esc(sentenceCase(row.status)), esc(testedInCell(row)), reason];
  });
  const caption = `Every WCAG 2.2 level A and AA criterion (${ledger.total}) and its status in this run`;
  return `<section aria-labelledby="ledger"><h2 id="ledger">${esc(LEDGER_HEADING)}</h2>
<p>${esc(ledgerSummary(ledger))}</p>
<p class="note">Settled means a rule in Vedilo's knowledge base tests the criterion; it is never a pass. Vedilo reports only what it found in what it tested, and a person checks the rest. Tested in names the window sizes and states the run used; tested on desktop only means no small screen, zoom or text spacing was tried. Criteria list version ${esc(ledger.criteriaVersion)}.</p>${siteNote ? `\n<p class="note">${esc(siteNote)}</p>` : ""}
<div class="scroll" role="region" aria-label="${esc(LEDGER_HEADING)} table" tabindex="0">${table(caption, ["Criterion", "Name", "Level", "Status", "Tested in", "Reason"], rows, true, "ledger")}</div>
</section>`;
}

function runSection(report: Report, unit: string): string {
  const run = report.run;
  const plans = run.plans.map((entry) => {
    if (entry.plan.status === "not_recorded") return [esc(entry.fixture), "Not recorded", "Not recorded"];
    const p = entry.plan.value;
    const approval = p.approval ? `${p.approval.kind} approval by ${p.approval.approvedBy} at ${p.approval.approvedAt}` : "Not approved";
    return [esc(entry.fixture), `${esc(p.planId)} (hash ${esc(p.planHash)}), source ${esc(p.source)}<br>Flows: ${esc(p.flows.map((f) => `${f.id}: ${f.scenario}, ${f.steps} steps`).join("; "))}`, `${esc(p.targetUrl)} (${esc(p.classification)})<br>${esc(approval)}`];
  });
  const flows = run.flows.map((flow) => [flow.fixture, flow.flowId, flow.scenario, sentenceCase(words(flow.status))]);
  const deviations = run.deviations.map((d) => [d.fixture, `${d.flowId}, step ${d.stepId}`, `Tier ${d.tier}`, d.reason]);
  const environment =
    run.environment.status === "recorded"
      ? (() => {
          const e = run.environment.value;
          return `<dl>${[
            field("Browser", esc(e.browser)),
            field("User agent", esc(e.userAgent)),
            field("Viewport", esc(`${e.viewport.width} by ${e.viewport.height} pixels`)),
            field("Locale", esc(e.locale)),
            field("Time zone", esc(e.timezone)),
            field("Feature flags", e.featureFlags.length ? esc(e.featureFlags.join(", ")) : "None"),
            ...(e.state ? [field("State", esc(describeState(e.state)))] : []),
          ].join("")}</dl>`;
        })()
      : "<p>Not recorded.</p>";
  return `<section aria-labelledby="run-details"><h2 id="run-details">Run details</h2>
<dl>${field("Run", esc(report.runId))}${field("Escalations", esc(run.escalations))}</dl>
<h3>Plans</h3>${plans.length ? table("Approved plans", [unit, "Plan", "Target and approval"], plans, true) : "<p>No plans.</p>"}
<h3>Flows</h3>${flows.length ? table("Flows run", [unit, "Flow", "Scenario", "Status"], flows) : "<p>No flows ran.</p>"}
<h3>Deviations</h3>${deviations.length ? table("Deviations from the plan", [unit, "Flow and step", "Tier", "Reason"], deviations) : "<p>No deviations recorded.</p>"}
<h3>Environment</h3>${environment}
<h3 id="warnings">Warnings</h3>${list(report.warnings, "None.")}
</section>`;
}

export interface HtmlOptions {
  /** What one entry of the run is called: "Fixture" for a benchmark run, "Audit call" for audit(page). */
  unitLabel?: string;
}

/**
 * Renders the report. Deterministic: the same report gives the same bytes. `evidenceBase` is the
 * relative path from the HTML file to the run folder, "" when the file sits in it.
 */
export function renderHtml(report: Report, evidenceBase = "", options: HtmlOptions = {}): string {
  const base = evidenceBase;
  const unit = options.unitLabel ?? "Fixture";
  const anchors = new Map<string, { anchor: string; label: string }[]>();
  const anchorOf = (finding: ReportFinding, anchor: string, label: string) => anchors.set(finding.id, [...(anchors.get(finding.id) ?? []), { anchor: `${anchor}-title`, label }]);
  report.findings.forEach((finding, index) => anchorOf(finding, `finding-${index + 1}`, `Finding ${index + 1}`));
  report.inconclusive.forEach((finding, index) => anchorOf(finding, `inconclusive-${index + 1}`, `Inconclusive ${index + 1}`));

  const findings = report.findings.length
    ? report.findings.map((finding, index) => findingBlock(finding, `finding-${index + 1}`, `Finding ${index + 1}`, [field(unit, esc(finding.fixture))], (ref) => evidencePath(base, finding.fixture, ref))).join("")
    : "<p>No confirmed or suspected failures.</p>";
  const inconclusive = report.inconclusive.length
    ? report.inconclusive.map((finding, index) => findingBlock(finding, `inconclusive-${index + 1}`, `Inconclusive ${index + 1}`, [field(unit, esc(finding.fixture))], (ref) => evidencePath(base, finding.fixture, ref))).join("")
    : "<p>No inconclusive results.</p>";
  const testFailures = report.testFailures.length ? report.testFailures.map((failure, index) => testFailureBlock(failure, index, unit, failure.fixture, (ref) => evidencePath(base, failure.fixture, ref))).join("") : "<p>No test failures.</p>";

  const headline = report.state === "no_results" ? "no results" : report.state === "no_failures" ? "no failures found, not a pass" : `${report.findings.length} failures found`;
  const title = `Accessibility report for run ${report.runId}: ${headline}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<header>
<h1>Accessibility report</h1>
<p class="standing">${esc(report.standingLine)}</p>
<p class="note">Evidence links are relative paths. To see the evidence, open this file with the evidence folder beside it.</p>
</header>
<main>
${summarySection(report)}
<section aria-labelledby="findings"><h2 id="findings">Findings</h2><p class="note">Most severe first, then by criterion.</p>${findings}</section>
<section aria-labelledby="inconclusive"><h2 id="inconclusive">Inconclusive results</h2><p class="note">The evidence did not settle these checks. The reason is given for each. They are not passes.</p>${inconclusive}</section>
<section aria-labelledby="test-failures"><h2 id="test-failures">${esc(TEST_FAILURES_HEADING)}</h2>${testFailures}</section>
${report.frames ? `${framesSection(report.frames, unit)}\n` : ""}${report.ledger ? `${ledgerSection(report.ledger)}\n` : ""}${coverageSection(report, anchors)}
${runSection(report, unit)}
</main>
</body>
</html>
`;
}

// ----- the site report (decision 0061) ----------------------------------------------------

export const SITE_HTML_FILE = "site-report.html";
export const SITE_FINDINGS_HEADING = "Site-level findings (suspected, a person decides)";
export const PAGES_HEADING = "What each page got";
export const PAGES_COVERED_HEADING = "Pages found and not tested";

/** What a fetched page's plan was, in words (decision 0060). */
export const SITE_PLAN_WORDS: Record<SiteReport["pages"][number]["plan"], string> = {
  discovery: "Full plan, from discovery",
  "any-view": "Full plan: the flows every view gets",
  "initial-state": "View-only rules: the page as loaded",
  none: "No plan: the page didn't open again",
};

const PAGE_NOT_TESTED_WORDS: Record<NonNullable<SiteReport["pages"][number]["notTestedReason"]>, string> = {
  "no-plan": "it got no plan, so nothing ran on it",
  "test-failure": "every flow ended in a test failure",
  parked: "every flow was parked",
  "test-failure-and-parked": "no flow completed: some ended in a test failure and the rest were parked",
};

const NOT_FETCHED_WORDS = { cap: "The page cap was reached before it was fetched.", robots: "robots.txt disallows it." } as const;
const SKIPPED_WORDS = { redirect: "It redirects to another address.", "not-html": "It isn't an HTML page.", "load-failed": "It didn't load." } as const;

/** Relative path from site-report.html to a site run's evidence file (evidence/page-NNN/…), each segment encoded. */
function siteEvidencePath(base: string, ref: string): string {
  return [...(base ? base.split("/") : []), "evidence", ...ref.split("/")].map((part) => (part === ".." ? part : encodeURIComponent(part))).join("/");
}

/** The site report's headings go one level deeper (template, criteria, finding); added after CSS so the single-run report keeps its bytes. */
const SITE_CSS = `
h3 { font-size: 1.25rem; margin: 1.5rem 0 0.5rem; }
h4 { font-size: 1.1rem; margin: 1rem 0 0.5rem; }
h5 { font-size: 1rem; margin: 0 0 0.5rem; }
.block > h4 { font-size: 1rem; margin-top: 0; }
`;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function siteSummarySection(report: SiteReport): string {
  const s = report.summary;
  const rows = [
    field("Pages", esc(report.coverage.line)),
    field("Confirmed failures", esc(s.confirmed)),
    field("Suspected failures", esc(s.suspected)),
    field("Inconclusive results", esc(s.inconclusive)),
    field("Site-level findings (suspected, a person decides)", esc(s.siteSuspected)),
    field("Test failures (blocked, not product issues)", esc(s.testFailures)),
    field("Pages with the full plan", esc(s.pagesFullPlan)),
    field("Pages with the view-only rules", esc(s.pagesViewOnly)),
    field("Fetched pages not tested", `${esc(s.pagesNotTested)} <a href="#pages">See what each page got</a>.`),
    ...(report.ledger ? [field(LEDGER_HEADING, `${esc(ledgerSummary(report.ledger))} <a href="#ledger">See the criteria ledger</a>.`)] : []),
  ];
  const warned = report.warnings.length > 0 ? `<p>${esc(count(report.warnings.length, "warning", "warnings"))}. See <a href="#warnings">the warnings</a>.</p>` : "";
  return `<section aria-labelledby="summary"><h2 id="summary">Summary</h2><p class="state">${esc(report.stateMessage)}</p>${warned}<dl>${rows.join("")}</dl></section>`;
}

/** The rows that say where a site finding was seen: its template and each of its pages, once. */
function siteWhere(finding: SiteReportFinding): string[] {
  const pages = finding.pages.length === 0 ? "<p>No page named.</p>" : `<p>${esc(`Seen on ${count(finding.pages.length, "page", "pages")}. The flow, step and element below are from the first.`)}</p><ul>${finding.pages.map((page) => `<li><code>${esc(page)}</code></li>`).join("")}</ul>`;
  return [...(finding.template !== null ? [field("Template", esc(finding.template))] : []), field("Pages", pages)];
}

function siteFindingsHtml(base: string, groups: SiteReport["siteFindings"], level: number, next: () => number): string {
  return groups
    .map((group) => {
      const heading = group.criteria.map(criterionText).join(" and ");
      const blocks = group.findings.map((finding) => {
        const n = next();
        return findingBlock(finding, `site-finding-${n}`, `Finding ${n}`, siteWhere(finding), (ref) => siteEvidencePath(base, ref), level + 1);
      });
      return `<h${level}>${esc(heading)}</h${level}>${blocks.join("")}`;
    })
    .join("");
}

function pagesSection(report: SiteReport): string {
  const rows = report.pages.map((row) => {
    const plan = [esc(SITE_PLAN_WORDS[row.plan]), ...(row.noDiscoveryPlan ? [esc(`Discovery's ${row.noDiscoveryPlan.kind}: ${row.noDiscoveryPlan.text}`)] : [])].join("<br>");
    const f = row.flows;
    const flows = esc(`${f.completed} completed, ${f.parked} parked, ${f.testFailure} ended in a test failure${row.tested ? "" : `. Not tested: ${PAGE_NOT_TESTED_WORDS[row.notTestedReason!]}`}`);
    const rules = row.rules.length === 0 ? "None" : row.rules.map((rule) => `<code>${esc(rule.id)}</code> v${esc(rule.version)}`).join(", ");
    const template = row.template === null ? "None" : `${esc(row.template)}${row.representative ? " (its first page)" : ""}`;
    return [`<code>${esc(row.page)}</code>`, template, plan, flows, rules];
  });
  const s = report.summary;
  const notTested = report.pages.filter((row) => !row.tested);
  const notTestedList = notTested.length === 0
    ? "<p>None: every fetched page completed at least one flow.</p>"
    : `<ul>${notTested.map((row) => `<li><code>${esc(row.page)}</code>: ${esc(PAGE_NOT_TESTED_WORDS[row.notTestedReason!])}.</li>`).join("")}</ul>`;
  return `<section aria-labelledby="pages"><h2 id="pages">${esc(PAGES_HEADING)}</h2>
<p>${esc(`${count(s.pagesFullPlan, "page", "pages")} got the full plan, ${count(s.pagesViewOnly, "page", "pages")} the view-only rules. Each template's first page gets the full plan; every other page of it is tested as loaded only, with the rules listed.`)}</p>
${rows.length ? `<div class="scroll" role="region" aria-label="${esc(PAGES_HEADING)} table" tabindex="0">${table("Each fetched page, its plan, its flows and the rules that ran", ["Page", "Template", "What it got", "Flows", "Rules that ran"], rows, true)}</div>` : "<p>No page was fetched.</p>"}
<h3>Fetched pages not tested</h3>${notTestedList}
</section>`;
}

function pagesCoveredSection(report: SiteReport): string {
  const c = report.coverage;
  const capped = c.notFetched.filter((page) => page.reason === "cap").length;
  const cap = c.capped ? `<p class="state">${esc(`The page cap stopped the crawl: ${count(capped, "page", "pages")} found ${capped === 1 ? "was" : "were"} not fetched, so this report doesn't cover ${capped === 1 ? "it" : "them"}.`)}</p>` : "";
  const notFetched = c.notFetched.length ? table("Pages found and not fetched", ["Page", "Why"], c.notFetched.map((page) => [`<code>${esc(page.page)}</code>`, esc(NOT_FETCHED_WORDS[page.reason])]), true) : "<p>None.</p>";
  const skipped = c.skipped.length ? table("Pages found and skipped", ["Page", "Why"], c.skipped.map((page) => [`<code>${esc(page.page)}</code>`, esc(SKIPPED_WORDS[page.reason])]), true) : "<p>None.</p>";
  const ambiguous = c.ambiguous.length ? `<ul>${c.ambiguous.map((id) => `<li><code>${esc(id)}</code></li>`).join("")}</ul>` : "<p>None.</p>";
  return `<section aria-labelledby="pages-covered"><h2 id="pages-covered">${esc(PAGES_COVERED_HEADING)}</h2>
<p>${esc(`${c.line}. Of ${count(c.pagesFound, "page", "pages")} found, the ones below were not tested, and nothing on them was judged. This is not a pass.`)}</p>${cap}
<h3>Not fetched</h3>${notFetched}
<h3>Skipped</h3>${skipped}
<h3>Ambiguous page ids</h3><p class="note">A page id with a scrubbed part, such as [token], stood for more than one address; only the first was fetched.</p>${ambiguous}
</section>`;
}

/** The ledger's note in a site report: what counts as tested over the pages. */
export const SITE_LEDGER_NOTE = "Over the pages: a criterion counts as tested when a page that completed a flow ran one of its rules. The site-level checks don't count toward it, because their rules are not in the knowledge base yet.";

/**
 * Renders the site report. Deterministic: the same report gives the same bytes. `evidenceBase` is
 * the relative path from the HTML file to the site run's folder, "" when the file sits in it.
 */
export function renderSiteHtml(report: SiteReport, evidenceBase = ""): string {
  const base = evidenceBase;
  let n = 0;
  const next = () => ++n;
  const byTemplate = report.templates
    .map((template) => `<h3>${esc(`Template ${template.id}: ${count(template.pages, "page", "pages")}, first page ${template.representative}`)}</h3>${siteFindingsHtml(base, template.byCriterion, 4, next)}`)
    .join("");
  const unplaced = report.unplaced.length
    ? `<h3>Findings that name no page</h3>${report.unplaced.map((finding) => {
        const k = next();
        return findingBlock(finding, `site-finding-${k}`, `Finding ${k}`, siteWhere(finding), (ref) => siteEvidencePath(base, ref), 4);
      }).join("")}`
    : "";
  const findings = byTemplate || unplaced ? `${byTemplate}${unplaced}` : "<p>No findings on the pages tested. This is not a pass.</p>";
  const siteFindings = report.siteFindings.length ? siteFindingsHtml(base, report.siteFindings, 3, next) : "<p>No site-level findings.</p>";
  const testFailures = report.testFailures.length
    ? report.testFailures.map((failure, index) => testFailureBlock(failure, index, "Page", failure.page, (ref) => siteEvidencePath(base, ref))).join("")
    : "<p>No test failures.</p>";

  const failures = report.summary.confirmed + report.summary.suspected;
  const headline = report.state === "no_results" ? "no results" : report.state === "no_failures" ? "no failures found, not a pass" : `${count(failures, "failure", "failures")} found`;
  const title = `Site accessibility report: ${report.coverage.line}, ${headline}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${CSS}${SITE_CSS}</style>
</head>
<body>
<header>
<h1>Site accessibility report</h1>
<p class="standing">${esc(report.standingLine)}</p>
<p class="note">Evidence links are relative paths. To see the evidence, open this file with the evidence folder beside it.</p>
</header>
<main>
${siteSummarySection(report)}
<section aria-labelledby="findings"><h2 id="findings">Findings by template</h2><p class="note">One finding per template, rule, criterion and component, with every page it was seen on, each once. Failures first, then inconclusive results, which are not passes.</p>${findings}</section>
<section aria-labelledby="site-findings"><h2 id="site-findings">${esc(SITE_FINDINGS_HEADING)}</h2><p class="note">${esc(SITE_FINDINGS_NOTE)}</p>${siteFindings}</section>
${pagesSection(report)}
<section aria-labelledby="test-failures"><h2 id="test-failures">${esc(TEST_FAILURES_HEADING)}</h2>${testFailures}</section>
${pagesCoveredSection(report)}
${report.ledger ? `${ledgerSection(report.ledger, SITE_LEDGER_NOTE)}\n` : ""}<section aria-labelledby="warnings"><h2 id="warnings">Warnings</h2>${list(report.warnings, "None.")}</section>
</main>
</body>
</html>
`;
}
