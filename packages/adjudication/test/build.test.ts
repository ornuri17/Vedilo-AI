import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  EMPTY_SET_MESSAGE,
  ISSUES_FILE,
  KEY_FILE,
  OverwriteError,
  TIE_BREAK_PAGE_FILE,
  TIE_BREAK_USAGE,
  TieBreakError,
  build,
  buildTieBreak,
  noTiesMessage,
  oneSidedEvidence,
  parseBuildArgs,
  parseTieBreakArgs,
} from "../src/build.ts";
import { EXIT, main, type Output } from "../src/cli.ts";
import { collect, loadSources } from "../src/collect.ts";
import { PAGE_FILE, PAGE_SCRIPT, renderPage } from "../src/page.ts";
import { RepoPathError } from "../src/paths.ts";
import { ADJUDICATION_FORMAT, adjudicationSchema, issuesFileSchema, keySchema, type Adjudication, type AdjudicationKey, type Choice } from "../src/schema.ts";
import { FAKE_TOKEN, RUN_ID, SEED, finding, report, reviewInputs, tempDir, vendor, vendorIssue, writeSources } from "./helpers.ts";

/** The page with its one script element taken out, which must be exactly the page script. */
function withoutPageScript(html: string): string {
  const element = `<script>${PAGE_SCRIPT}</script>`;
  expect(html.split(element)).toHaveLength(2);
  return html.replace(element, "");
}

const REPO = fileURLToPath(new URL("../../../", import.meta.url)).replace(/\/$/, "");
const NOW = new Date("2026-12-28T10:00:00Z");

function buffer(): Output & { lines: string[] } {
  const lines: string[] = [];
  return { lines, out: (line) => lines.push(`out: ${line}`), err: (line) => lines.push(`err: ${line}`) };
}

function built(inputs = reviewInputs()) {
  const sources = writeSources(inputs);
  const outDir = join(tempDir(), "review");
  const result = build({ ...sources, outDir, seed: SEED, now: NOW });
  if (result.status !== "built") throw new Error(result.message);
  const html = readFileSync(result.page, "utf8");
  const key = keySchema.parse(JSON.parse(readFileSync(result.key, "utf8"))) as AdjudicationKey;
  return { result, html, key, sources, outDir };
}

/** Each issue's article, by the source the key gives it. */
function articles(html: string, key: AdjudicationKey): { id: string; source: string; markup: string }[] {
  return [...html.matchAll(/<article class="issue"[^>]*aria-labelledby="(i-[0-9a-z]{6})">[\s\S]*?<\/article>/g)].map((match) => ({
    id: match[1]!,
    source: key.entries.find((entry) => entry.id === match[1])!.source,
    markup: match[0],
  }));
}

/** The markup with every text and attribute value taken out: what is left is the fields and how they are built. */
function skeleton(markup: string): string {
  return markup
    .replace(/="[^"]*"/g, "")
    .replace(/>[^<]+</g, "><")
    .replace(/(<figure>.*?<\/figure>)+/g, "<figures>");
}

const fieldLabels = (markup: string) => [...markup.matchAll(/<dt>([^<]*)<\/dt>/g)].map((match) => match[1]);

describe("adjudicate build", () => {
  it("writes adjudicate.html and key.json, one issue per finding and vendor issue", () => {
    const { result, html, key, outDir } = built();
    expect(result).toMatchObject({ status: "built", issues: 5, reportedByBoth: 0, page: join(outDir, PAGE_FILE), key: join(outDir, KEY_FILE) });
    expect(key.entries.map((entry) => entry.source).sort()).toEqual(["agent", "agent", "vendor", "vendor", "vendor"]);
    expect(articles(html, key).map((item) => item.id)).toEqual(key.entries.map((entry) => entry.id));
    // The key is Or's alone.
    expect(statSync(result.key).mode & 0o077).toBe(0);
  });

  it("holds none of the words agent or vendor, the rule ids, the finding ids, the run id or the evidence file names", () => {
    const { html, key } = built();
    const inputs = reviewInputs();
    const banned = [
      "agent",
      "vendor",
      ...inputs.report.findings.map((item) => item.rule.id),
      ...inputs.report.findings.map((item) => item.id),
      ...inputs.vendor.issues.map((item) => item.id),
      RUN_ID,
      "focus-k1-focused.png",
      "focus-k1-unfocused.png",
      "focus-k1",
      "empty-submit-s1-s1-trace.json",
      "initial-state-s1-after.json",
      "initial-state-s1-style.json",
      "v1.png",
      "v1b.png",
      "v2.png",
      "screenshot/",
      "main/form/textbox",
      key.seed,
      "confirmed",
      "suspected",
      "serious",
      "severity",
      "verdict",
    ];
    const lower = html.toLowerCase();
    for (const word of banned) expect(lower, word).not.toContain(word.toLowerCase());
  });

  it("renders the same fields, built the same way, whichever side reported the issue", () => {
    const { html, key } = built();
    const byId = new Map(articles(html, key).map((item) => [item.id, item]));
    const issueFor = (source: string, has: (markup: string) => boolean) => [...byId.values()].find((item) => item.source === source && has(item.markup))!;
    // The finding with an element and screenshots, and the vendor issue shaped like it.
    const agentFull = issueFor("agent", (markup) => markup.includes("<figure>"));
    const vendorFull = issueFor("vendor", (markup) => markup.includes("<figure>") && !markup.includes("<pre"));
    expect(fieldLabels(agentFull.markup)).toEqual(["WCAG criterion", "Where", "Expected", "Observed", "Evidence"]);
    expect(fieldLabels(vendorFull.markup)).toEqual(fieldLabels(agentFull.markup));
    expect(skeleton(vendorFull.markup)).toBe(skeleton(agentFull.markup));
    // The finding with neither, and the vendor issue with neither.
    const agentBare = issueFor("agent", (markup) => !markup.includes("<figure>"));
    const vendorBare = issueFor("vendor", (markup) => !markup.includes("<figure>"));
    expect(fieldLabels(agentBare.markup)).toEqual(["WCAG criterion", "Where", "Expected", "Observed"]);
    expect(skeleton(vendorBare.markup)).toBe(skeleton(agentBare.markup));
    // Steps and text evidence add their own rows, in the designer's order, and nothing else.
    const vendorSteps = issueFor("vendor", (markup) => markup.includes("<pre"));
    expect(fieldLabels(vendorSteps.markup)).toEqual(["WCAG criterion", "Where", "Expected", "Observed", "Steps to reproduce", "Evidence"]);
  });

  it("shows the fresh state: 0 of n judged and every status Not judged", () => {
    const { html } = built();
    expect(html).toContain('<p class="count"><span id="done-count">0</span> of 5 judged</p>');
    expect(html).toContain("<title>Blind review: 5 accessibility issues, 0 judged</title>");
    expect(html.match(/<p class="pill"[^>]*><span aria-hidden="true">○ <\/span>Not judged<\/p>/g)).toHaveLength(5);
    expect(html.match(/<span class="row-status"[^>]*>Not judged<\/span>/g)).toHaveLength(5);
    expect(html).not.toMatch(/<input[^>]* checked/);
    expect(html).toContain("<h1>Review 5 accessibility issues</h1>");
    expect(html).toContain("built 28 December 2026");
  });

  it("is one self-contained file: only its own script, no request, nothing loaded from elsewhere", () => {
    const { html } = built();
    const markup = withoutPageScript(html);
    expect(markup).not.toMatch(/<script|<link|<iframe|<object|<embed|@import|url\(/i);
    for (const match of markup.matchAll(/\b(?:src|href)="([^"]*)"/g)) expect(match[1]).toMatch(/^(#i-[0-9a-z]{6}|#export-title|data:image\/(png|jpeg);base64,)/);
    const hash = createHash("sha256").update(PAGE_SCRIPT, "utf8").digest("base64");
    expect(html).toContain(`content="default-src 'none'; script-src 'sha256-${hash}'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`);
  });

  it("escapes text from the tested page and the vendor list, and scrubs it", () => {
    const inputs = reviewInputs();
    inputs.vendor.issues[2] = vendorIssue({ id: "V-3", where: { page: `Sign-up "page" <script>alert(1)</script>` }, observed: `Saw ${FAKE_TOKEN} & <img src=x onerror=alert(2)>`, steps: undefined, evidence: { images: [{ file: "v2.png", caption: `"><b>caption</b>` }] } });
    const { html } = built(inputs);
    expect(withoutPageScript(html)).not.toMatch(/<script|<img src=x|<b>caption/);
    expect(html).toContain("Sign-up &quot;page&quot; &lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&amp; &lt;img src=x onerror=alert(2)&gt;");
    expect(html).not.toContain(FAKE_TOKEN);
  });

  it("gives the same bytes for the same seed and date", () => {
    expect(built().html).toBe(built().html);
  });

  it("refuses an output folder inside the repository, and writes nothing there", () => {
    const sources = writeSources();
    const inside = join(REPO, "packages", "adjudication", "review-out");
    expect(() => build({ ...sources, outDir: inside, seed: SEED, now: NOW })).toThrow(RepoPathError);
    expect(() => build({ ...sources, outDir: REPO, seed: SEED, now: NOW })).toThrow(/is inside the repository/);
    expect(existsSync(inside)).toBe(false);
    expect(existsSync(join(REPO, PAGE_FILE))).toBe(false);
    expect(existsSync(join(REPO, KEY_FILE))).toBe(false);
    expect(existsSync(join(REPO, ISSUES_FILE))).toBe(false);
  });

  it("never replaces a page or key a build already wrote", () => {
    const { sources, outDir, result } = built();
    const before = readFileSync(result.key, "utf8");
    expect(() => build({ ...sources, outDir, now: NOW })).toThrow(OverwriteError);
    expect(readFileSync(result.key, "utf8")).toBe(before);
  });

  it("writes nothing for an empty set and says why", () => {
    const sources = writeSources({ report: report([]), vendor: vendor([]) });
    const outDir = join(tempDir(), "review");
    expect(build({ ...sources, outDir, seed: SEED })).toEqual({ status: "empty", message: EMPTY_SET_MESSAGE });
    expect(existsSync(outDir)).toBe(false);
  });

  it("says so when every vendor issue matches a finding, so nothing is left to review", () => {
    const sources = writeSources({ report: report([finding()]), vendor: vendor([vendorIssue({ matchedFindingId: "run-1-f1" })]) });
    const result = build({ ...sources, outDir: join(tempDir(), "review"), seed: SEED });
    expect(result).toEqual({ status: "empty", message: "No issues to review: each of the 1 vendor issue is matched to a finding, so both sides reported it. Nothing was built." });
  });
});

describe("one-sided evidence", () => {
  const setFor = (inputs: ReturnType<typeof reviewInputs>) => {
    const sources = writeSources(inputs);
    return collect({ ...loadSources(sources), seed: SEED });
  };

  it("warns when only one side has screenshots or text evidence", () => {
    const inputs = reviewInputs();
    inputs.report.findings[0] = finding({ evidence: [{ found: true, kind: "tree_diff", ref: `${RUN_ID}/tree_diff/initial-state-s1-after.json` }] });
    expect(oneSidedEvidence(setFor(inputs))).toEqual([
      "Only the vendor's issues have screenshots, so a reviewer could tell the source from them. Run the audit with screenshots on, or take the images out of the vendor file.",
      "Only the vendor's issues have text evidence, so a reviewer could tell the source from them. Consider taking the text evidence out of the vendor file.",
    ]);
  });

  it("says nothing when both sides have screenshots, or when the set has one side only", () => {
    const inputs = reviewInputs();
    inputs.vendor.issues = inputs.vendor.issues.map((issue) => ({ ...issue, evidence: { images: issue.evidence?.images ?? [] } }));
    expect(oneSidedEvidence(setFor(inputs))).toEqual([]);
    expect(oneSidedEvidence(setFor({ ...inputs, vendor: vendor([]) }))).toEqual([]);
  });
});

describe("the tie-break heading", () => {
  it("reads Break {n} ties, says earlier judgments are hidden, and is otherwise the same page", () => {
    const { result, key } = built();
    const sources = writeSources();
    const set = collect({ ...loadSources(sources), seed: SEED });
    const html = renderPage({ setId: set.setId, issues: set.issues.slice(0, 2), builtAt: NOW, mode: "tie-break" });
    expect(html).toContain("<h1>Break 2 ties</h1>");
    expect(html).toContain("<p>Two reviewers judged these issues differently. You don't see their judgments.</p>");
    expect(html).not.toContain("Review 2 accessibility issues</h1>");
    expect(html.match(/<article /g)).toHaveLength(2);
    expect(result.setId).toBe(key.setId);
    expect(renderPage({ setId: set.setId, issues: set.issues.slice(0, 1), builtAt: NOW, mode: "tie-break" })).toContain("<h1>Break 1 tie</h1>");
  });
});

describe("the package README", () => {
  it("holds the data-hygiene line", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    expect(readme).toContain("Vendor files, keys, built pages and returned judgments stay outside this repo. Never commit them.");
  });
});

describe("the build command", () => {
  it("builds from the three paths and prints where the files are", async () => {
    const sources = writeSources();
    const outDir = join(tempDir(), "review");
    const output = buffer();
    expect(await main(["build", "--report", sources.reportFile, "--vendor", sources.vendorFile, "--out", outDir], output)).toBe(EXIT.ok);
    expect(output.lines[0]).toMatch(/^out: Built set s-[0-9a-z]{8}: 5 issues to review\.$/);
    expect(output.lines).toContain(`out:   ${join(outDir, PAGE_FILE)}: send this page to the reviewers.`);
    expect(output.lines).toContain(`out:   ${join(outDir, KEY_FILE)}: keep this key, and never send it. The merge needs it.`);
    expect(output.lines).toContain(`out:   ${join(outDir, ISSUES_FILE)}: keep this beside the key. A tie-break page is built from it.`);
    expect([PAGE_FILE, KEY_FILE, ISSUES_FILE].every((name) => existsSync(join(outDir, name)))).toBe(true);
  });

  it("prints the empty-set message, writes nothing and exits non-zero", async () => {
    const sources = writeSources({ report: report([]), vendor: vendor([]) });
    const outDir = join(tempDir(), "review");
    const output = buffer();
    expect(await main(["build", "--report", sources.reportFile, "--vendor", sources.vendorFile, "--out", outDir], output)).toBe(EXIT.refused);
    expect(output.lines).toEqual([`err: ${EMPTY_SET_MESSAGE}`]);
    expect(existsSync(outDir)).toBe(false);
  });

  it("exits 1 with the reason for an output folder inside the repo or a broken vendor file", async () => {
    const sources = writeSources();
    const inside = buffer();
    expect(await main(["build", "--report", sources.reportFile, "--vendor", sources.vendorFile, "--out", join(REPO, "out")], inside)).toBe(EXIT.refused);
    expect(inside.lines).toEqual([expect.stringMatching(/^err: The output folder .* is inside the repository/)]);
    writeFileSync(sources.vendorFile, "{");
    const broken = buffer();
    expect(await main(["build", "--report", sources.reportFile, "--vendor", sources.vendorFile, "--out", join(tempDir(), "review")], broken)).toBe(EXIT.refused);
    expect(broken.lines).toEqual([expect.stringMatching(/^err: The vendor file .* is not JSON$/)]);
  });

  it("prints the warnings on stderr", async () => {
    const inputs = reviewInputs();
    inputs.report.findings[0] = finding({ evidence: [{ found: true, kind: "tree_diff", ref: `${RUN_ID}/tree_diff/initial-state-s1-after.json` }] });
    const sources = writeSources(inputs);
    const output = buffer();
    expect(await main(["build", "--report", sources.reportFile, "--vendor", sources.vendorFile, "--out", join(tempDir(), "review")], output)).toBe(EXIT.ok);
    expect(output.lines.filter((line) => line.startsWith("err: Warning: Only the vendor's issues have"))).toHaveLength(2);
  });

  it("exits 2 for missing, repeated or unknown arguments", async () => {
    expect(parseBuildArgs(["--report", "r.json", "--vendor", "v.json"])).toEqual({ error: "Missing --out." });
    expect(parseBuildArgs(["--report", "r.json", "--report", "s.json"])).toEqual({ error: "--report is given twice." });
    expect(parseBuildArgs(["--report", "--vendor"])).toEqual({ error: "--report needs a path." });
    expect(parseBuildArgs(["--seed", "x"])).toEqual({ error: "Unknown argument: --seed" });
    const output = buffer();
    expect(await main(["build", "--report", "r.json"], output)).toBe(EXIT.usage);
    expect(output.lines[0]).toBe("err: Missing --vendor, --out.");
  });
});

// ----- the tie-break round (#67) ------------------------------------------------------------

const NOTE_A = "Reviewer A's note: the label sits in a quokka tooltip";
const NOTE_B = "Reviewer B's note: the name comes from a wombat attribute";

/** A's and B's exported files for a built set: A says real to all, B differs on the issues at `tieAt`. */
function firstRound(outDir: string, key: AdjudicationKey, tieAt: number[], tieChoice: Choice = "not_real") {
  const file = (reviewer: string, note: string, choiceAt: (index: number) => Choice) =>
    adjudicationSchema.parse({
      format: ADJUDICATION_FORMAT,
      setId: key.setId,
      reviewer,
      exportedAt: "2026-12-28T10:00:00Z",
      judgments: key.entries.map((entry, index) => ({ id: entry.id, choice: choiceAt(index), note })),
    });
  const write = (name: string, value: Adjudication) => {
    const path = join(tempDir(), name);
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const fileA = write("adjudication-a.json", file("Dana Reviewer", NOTE_A, () => "real"));
  const fileB = write("adjudication-b.json", file("Noa Reviewer", NOTE_B, (index) => (tieAt.includes(index) ? tieChoice : "real")));
  return { fileA, fileB, keyFile: join(outDir, KEY_FILE), ties: tieAt.map((index) => key.entries[index]!.id) };
}

describe("the issues file", () => {
  it("goes beside the key: the page's issues in page order, readable by Or alone, with nothing the page doesn't show", () => {
    const { result, key, outDir } = built();
    expect(result.status === "built" && result.issuesFile).toBe(join(outDir, ISSUES_FILE));
    const stored = issuesFileSchema.parse(JSON.parse(readFileSync(join(outDir, ISSUES_FILE), "utf8")));
    expect(stored.setId).toBe(key.setId);
    expect(stored.issues.map((issue) => issue.id)).toEqual(key.entries.map((entry) => entry.id));
    expect(statSync(join(outDir, ISSUES_FILE)).mode & 0o077).toBe(0);
    // The same blindness as the page: no source, rule or finding id.
    const raw = readFileSync(join(outDir, ISSUES_FILE), "utf8");
    for (const word of ["agent", "vendor", "rule.forms.label-present", "run-1-f1", "V-1", "focus-k1-focused.png"]) expect(raw).not.toContain(word);
  });

  it("is never replaced either", () => {
    const { sources, outDir, result } = built();
    const before = readFileSync(join(outDir, ISSUES_FILE), "utf8");
    rmSync(result.status === "built" ? result.page : "");
    rmSync(result.status === "built" ? result.key : "");
    expect(() => build({ ...sources, outDir, seed: SEED, now: NOW })).toThrow(OverwriteError);
    expect(readFileSync(join(outDir, ISSUES_FILE), "utf8")).toBe(before);
  });
});

describe("the tie-break build", () => {
  it("holds only the disagreed issues, under the first page's ids and in its order, with the Break {n} ties heading", () => {
    const { html, key, outDir } = built();
    const round = firstRound(outDir, key, [3, 1]);
    const result = buildTieBreak({ judgmentFiles: [round.fileA, round.fileB], keyFile: round.keyFile, now: NOW });
    expect(result).toEqual({ status: "built", setId: key.setId, ties: 2, issues: 5, page: join(outDir, TIE_BREAK_PAGE_FILE) });
    const tieBreak = readFileSync(join(outDir, TIE_BREAK_PAGE_FILE), "utf8");
    const ids = articles(tieBreak, key).map((item) => item.id);
    expect(ids).toEqual([key.entries[1]!.id, key.entries[3]!.id]);
    expect(ids.every((id) => articles(html, key).some((item) => item.id === id))).toBe(true);
    expect(tieBreak).toContain("<h1>Break 2 ties</h1>");
    expect(tieBreak).toContain("<p>Two reviewers judged these issues differently. You don't see their judgments.</p>");
    expect(tieBreak).toContain(`<body data-set="${key.setId}" data-round="tie-break">`);
    // The first page is untouched.
    expect(readFileSync(join(outDir, PAGE_FILE), "utf8")).toBe(html);
  });

  it("holds no earlier judgment in its text or attributes: no note, name or choice of A or B", () => {
    const { key, outDir } = built();
    const round = firstRound(outDir, key, [0, 2, 4]);
    expect(buildTieBreak({ judgmentFiles: [round.fileA, round.fileB], keyFile: round.keyFile, now: NOW }).status).toBe("built");
    const tieBreak = withoutPageScript(readFileSync(join(outDir, TIE_BREAK_PAGE_FILE), "utf8"));
    for (const earlier of [NOTE_A, NOTE_B, "quokka", "wombat", "Dana", "Noa", "Reviewer A", "Reviewer B", "adjudication-a", "adjudication-b"]) {
      expect(tieBreak, earlier).not.toContain(earlier);
    }
    // No radio is chosen, no status says judged, and no attribute carries a choice.
    expect(tieBreak).not.toMatch(/<input[^>]*\schecked/);
    expect(tieBreak.match(/<input type="radio"/g)).toHaveLength(9);
    expect(tieBreak).not.toMatch(/data-(choice|judg|saved)/);
    expect(tieBreak).toContain('<p class="count"><span id="done-count">0</span> of 3 judged</p>');
    expect(tieBreak.match(/○ <\/span>Not judged/g)).toHaveLength(3);
  });

  it("is the same page, byte for byte, whatever A and B chose: only the ids of the ties reach it", () => {
    const pages = (["not_real", "out_of_scope"] as const).map((tieChoice) => {
      const { key, outDir } = built();
      const round = firstRound(outDir, key, [1, 3], tieChoice);
      buildTieBreak({ judgmentFiles: [round.fileA, round.fileB], keyFile: round.keyFile, now: NOW });
      return readFileSync(join(outDir, TIE_BREAK_PAGE_FILE), "utf8");
    });
    expect(pages[0]).toBe(pages[1]);
    // And it is the review page in its tie-break mode, rendered from the stored issues alone.
    const { key, outDir } = built();
    const stored = issuesFileSchema.parse(JSON.parse(readFileSync(join(outDir, ISSUES_FILE), "utf8")));
    const ties = [stored.issues[1]!, stored.issues[3]!];
    expect(pages[0]).toBe(renderPage({ setId: key.setId, issues: ties, builtAt: NOW, mode: "tie-break" }));
  });

  it("builds nothing when the two reviewers agree, and says so plainly", async () => {
    const { key, outDir } = built();
    const round = firstRound(outDir, key, []);
    expect(buildTieBreak({ judgmentFiles: [round.fileA, round.fileB], keyFile: round.keyFile, now: NOW })).toEqual({ status: "no ties", message: noTiesMessage(5, key.setId) });
    expect(noTiesMessage(5, key.setId)).toBe(`No ties to break: the two reviewers judged all 5 issues of set ${key.setId} the same way. Nothing was built. Merge without --tie-break.`);
    expect(existsSync(join(outDir, TIE_BREAK_PAGE_FILE))).toBe(false);
    const output = buffer();
    expect(await main(["build", "--tie-break", round.fileA, round.fileB, "--key", round.keyFile], output)).toBe(EXIT.ok);
    expect(output.lines).toEqual([`out: ${noTiesMessage(5, key.setId)}`]);
    expect(existsSync(join(outDir, TIE_BREAK_PAGE_FILE))).toBe(false);
  });

  it("refuses the reviewers' files the merge would refuse, in the same words, ending Nothing was built.", () => {
    const { key, outDir } = built();
    const round = firstRound(outDir, key, [1]);
    const short = adjudicationSchema.parse({ ...JSON.parse(readFileSync(round.fileB, "utf8")) });
    short.judgments = short.judgments.slice(1);
    writeFileSync(round.fileB, JSON.stringify(short));
    expect(() => buildTieBreak({ judgmentFiles: [round.fileA, round.fileB], keyFile: round.keyFile })).toThrow(
      `${round.fileB} has no judgment for 1 issue of set ${key.setId}: ${key.entries[0]!.id}. Nothing was built.`,
    );
    const otherKey = join(tempDir(), "key.json");
    writeFileSync(otherKey, JSON.stringify({ ...key, setId: "s-9z8y7x6w" }));
    expect(() => buildTieBreak({ judgmentFiles: [round.fileA, round.fileA], keyFile: otherKey })).toThrow(`The key file doesn't match set ${key.setId}. Nothing was built.`);
    expect(existsSync(join(outDir, TIE_BREAK_PAGE_FILE))).toBe(false);
  });

  it("refuses an issues file that is missing or isn't the key's set, and writes nothing", () => {
    const { key, outDir } = built();
    const round = firstRound(outDir, key, [1]);
    const issuesFile = join(outDir, ISSUES_FILE);
    const stored = issuesFileSchema.parse(JSON.parse(readFileSync(issuesFile, "utf8")));
    writeFileSync(issuesFile, JSON.stringify({ ...stored, issues: stored.issues.slice(1) }));
    const run = () => buildTieBreak({ judgmentFiles: [round.fileA, round.fileB], keyFile: round.keyFile });
    expect(run).toThrow(TieBreakError);
    expect(run).toThrow(`The issues file ${issuesFile} doesn't match the key of set ${key.setId}. Nothing was built.`);
    writeFileSync(issuesFile, JSON.stringify({ ...stored, issues: [...stored.issues].reverse() }));
    expect(run).toThrow(/doesn't match the key/);
    rmSync(issuesFile);
    expect(run).toThrow(`The issues file ${issuesFile} couldn't be read: ENOENT. The tie-break page is built from the issues.json the build wrote beside the key, so keep the two together. Nothing was built.`);
    expect(existsSync(join(outDir, TIE_BREAK_PAGE_FILE))).toBe(false);
  });

  it("writes to --out when given, refuses a folder inside the repository and never replaces a tie-break page", () => {
    const { key, outDir } = built();
    const round = firstRound(outDir, key, [1]);
    const options = { judgmentFiles: [round.fileA, round.fileB] as [string, string], keyFile: round.keyFile, now: NOW };
    const elsewhere = join(tempDir(), "tie-break");
    expect(buildTieBreak({ ...options, outDir: elsewhere })).toMatchObject({ status: "built", page: join(elsewhere, TIE_BREAK_PAGE_FILE) });
    const inside = join(REPO, "packages", "adjudication", "tie-break-out");
    expect(() => buildTieBreak({ ...options, outDir: inside })).toThrow(RepoPathError);
    expect(existsSync(inside)).toBe(false);
    expect(buildTieBreak(options).status).toBe("built");
    expect(() => buildTieBreak(options)).toThrow(OverwriteError);
  });

  it("prints where the page is and who it goes to, and exits 2 for broken arguments", async () => {
    const { key, outDir } = built();
    const round = firstRound(outDir, key, [0, 1]);
    const output = buffer();
    expect(await main(["build", "--key", round.keyFile, "--tie-break", round.fileA, round.fileB], output)).toBe(EXIT.ok);
    expect(output.lines).toEqual([
      `out: Built the tie-break page of set ${key.setId}: 2 of 5 issues to settle.`,
      `out:   ${join(outDir, TIE_BREAK_PAGE_FILE)}: send this page to a third reviewer, not to either of the first two.`,
      "out: Merge with --tie-break and the file the third reviewer sends back.",
    ]);
    expect(parseTieBreakArgs(["--tie-break", "a.json", "b.json", "--key", "k.json", "--out", "o"])).toEqual({ judgmentFiles: ["a.json", "b.json"], keyFile: "k.json", outDir: "o" });
    expect(parseTieBreakArgs(["--tie-break", "a.json", "--key", "k.json"])).toEqual({ error: "--tie-break needs the two reviewers' judgments files." });
    expect(parseTieBreakArgs(["--tie-break", "a.json", "b.json"])).toEqual({ error: "Missing --key." });
    expect(parseTieBreakArgs(["--tie-break", "a.json", "b.json", "--key", "k.json", "--report", "r.json"])).toEqual({ error: "Unknown argument: --report" });
    const usage = buffer();
    expect(await main(["build", "--tie-break", "a.json", "b.json"], usage)).toBe(EXIT.usage);
    expect(usage.lines).toEqual(["err: Missing --key.", `err: usage: ${TIE_BREAK_USAGE}`]);
  });
});
