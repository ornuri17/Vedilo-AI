import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EMPTY_SET_MESSAGE, KEY_FILE, OverwriteError, build, oneSidedEvidence, parseBuildArgs } from "../src/build.ts";
import { EXIT, main, type Output } from "../src/cli.ts";
import { collect, loadSources } from "../src/collect.ts";
import { PAGE_FILE, PAGE_SCRIPT, renderPage } from "../src/page.ts";
import { RepoPathError } from "../src/paths.ts";
import { keySchema, type AdjudicationKey } from "../src/schema.ts";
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
    expect(existsSync(join(outDir, PAGE_FILE)) && existsSync(join(outDir, KEY_FILE))).toBe(true);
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
