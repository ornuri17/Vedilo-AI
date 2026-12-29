// The text of `ally-ai watch` (watch-text.ts): the quiet line, the sections and the trend table,
// page text kept inert in every value (findings, folders, run names, reasons, criteria), and the
// scrub canary with the secrets write.browser.test.ts plants in a page (the #23 secret test).

import { describe, expect, it } from "vitest";
import { STANDING_LINE, type ReportFinding, type WatchedFinding, type WatchResult, type WatchState } from "@ally-ai/reporting";
import { NO_BASELINE } from "../src/cli.ts";
import { GAP_CELL, quietLine, watchText } from "../src/watch-text.ts";
import { CODE, EMAIL, LONG_TOKEN, PASSWORD, SECRETS, TYPED_CODE, TYPED_EMAIL, URL_TOKEN } from "./secrets.ts";

let ids = 0;
function finding(overrides: Partial<ReportFinding> = {}): ReportFinding {
  const id = ++ids;
  return {
    id: `f-${id}`,
    fixture: "audit-1",
    title: "Form control has no label",
    verdict: "confirmed_failure",
    evidenceStrength: "dom",
    criteria: [{ id: "1.3.1", title: "Info and Relationships", level: "A" }],
    rule: { id: "rule.forms.label-present", version: 1 },
    severity: "serious",
    confidence: 1,
    flowId: "audit-1",
    stepId: "audit-1/view",
    element: { role: "textbox", name: "", treePath: `main/form/textbox[${id}]` },
    expected: "the input has a programmatic label",
    observed: "the input has no programmatic label",
    evidence: [{ found: true, kind: "tree_diff", ref: "run-1/tree_diff/view.json" }],
    assumptions: [],
    limitations: [],
    ...overrides,
  };
}

const present: WatchState = { state: "present", verdict: "confirmed_failure" };
const absent: WatchState = { state: "absent" };

function entry(overrides: Partial<ReportFinding> = {}, folder = "signup", states: WatchState[] = [absent, present]): WatchedFinding {
  const each = finding(overrides);
  return { folder, key: `${folder}|${each.rule.id}|${each.element?.treePath ?? "(page)"}`, finding: each, states };
}

function result(parts: Partial<WatchResult> = {}): WatchResult {
  const value: WatchResult = {
    runs: ["run-1", "run-2"],
    latest: "run-2",
    gaps: [],
    baseline: true,
    new: [],
    fixed: [],
    stillOpen: [],
    flaky: [],
    notChecked: [],
    trend: [{ criterion: "1.3.1", counts: [0, 1] }],
    newConfirmed: 0,
    fails: false,
    ...parts,
  };
  value.newConfirmed = value.new.filter(({ finding }) => finding.verdict === "confirmed_failure").length;
  value.fails = value.baseline && value.newConfirmed > 0;
  return value;
}

const lines = (text: string) => text.split("\n");
/** The text with every inline code span taken out: what Markdown would read as Markdown. */
const outsideCode = (text: string) => text.split("\n").map((line) => line.split("`").filter((_part, index) => index % 2 === 0).join("")).join("\n");

describe("watchText", () => {
  it("is the one quiet line when nothing is new or fixed, measured from the last run read", () => {
    const quiet = result({ runs: ["run-1", "run-2", "run-3"], latest: "run-3", gaps: [{ run: "run-2", reason: "the run holds no report" }], stillOpen: [entry(), entry()], flaky: [entry()], notChecked: [{ ...entry(), reason: "blocked" }] });
    expect(watchText(quiet)).toBe("Nothing new or fixed since `run-1`: 2 still open, 1 flaky, 1 not checked.");
    expect(quietLine(quiet)).toBe(watchText(quiet));
  });

  const full = result({
    runs: ["run-1", "run-2", "run-3", "run-4"],
    latest: "run-4",
    gaps: [{ run: "run-3", reason: "the run holds no report" }],
    new: [{ ...entry(), was: "suspected_failure" }, entry({ verdict: "suspected_failure", rule: { id: "rule.names.descriptive", version: 2 } })],
    fixed: [entry({ rule: { id: "rule.forms.error-text", version: 1 } })],
    stillOpen: [entry()],
    notChecked: [{ ...entry({ rule: { id: "rule.focus.visible", version: 3 } }), reason: "audit-1 hit a test failure (captcha): the page asks for a CAPTCHA" }],
    flaky: [entry({ rule: { id: "rule.images.alt", version: 1 } }, "signup", [present, absent, { state: "unknown", reason: "gap" }, present])],
    trend: [
      { criterion: "1.3.1", counts: [2, 1, null, 3] },
      { criterion: "2.4.11", counts: [null, null, null, null] },
    ],
  });
  const text = watchText(full);

  it("has a heading, the window and the counts, then the sections in order, the trend and the standing line", () => {
    expect(lines(text).slice(0, 5)).toEqual(["### Ally AI watch: 1 new confirmed finding in `run-4`", "", "Since `run-2`, over the last 4 runs.", "", "New 2, fixed 1, still open 1, flaky 1, not checked 1."]);
    const at = (needle: string) => {
      const index = text.indexOf(needle);
      expect(index, needle).toBeGreaterThanOrEqual(0);
      return index;
    };
    const order = [
      at("**New (2)**"),
      at("**Fixed (1)**"),
      at("**Not checked, so not counted as fixed (1)**"),
      at("**Flaky, so it sets no exit code (1)**"),
      at("**Runs that couldn't be read, so not counted (1)**"),
      at("**Confirmed findings per criterion**"),
      at(STANDING_LINE),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text.endsWith(STANDING_LINE)).toBe(true);
  });

  it("writes each finding with its verdict, rule, criteria, element, folder and call", () => {
    expect(text).toMatch(/\n- \*\*confirmed\*\* \(was suspected\) `rule\.forms\.label-present` v1, WCAG `1\.3\.1`, `textbox` \(empty\) at `main\/form\/textbox\[\d+\]` in `signup`, `audit-1`\n/);
    expect(text).toMatch(/\n- \*\*suspected\*\* `rule\.names\.descriptive` v2, /);
    expect(text).toContain(": `audit-1 hit a test failure (captcha): the page asks for a CAPTCHA`");
    expect(text).toMatch(/`rule\.images\.alt` v1, .*; found in 2 of the 3 runs that checked it\n/);
    expect(text).toContain("- `run-3`: `the run holds no report`");
  });

  it("shows a gap in the trend as a gap, never 0", () => {
    expect(text).toContain("| Criterion | `run-1` | `run-2` | `run-3` | `run-4` |");
    expect(text).toContain("| --- | ---: | ---: | ---: | ---: |");
    expect(text).toContain(`| \`1.3.1\` | 2 | 1 | ${GAP_CELL} | 3 |`);
    expect(text).toContain(`| \`2.4.11\` | ${GAP_CELL} | ${GAP_CELL} | ${GAP_CELL} | ${GAP_CELL} |`);
  });

  it("says there is no baseline, and is never the quiet line then", () => {
    const first = watchText(result({ runs: ["run-1"], latest: "run-1", baseline: false, trend: [{ criterion: "1.3.1", counts: [0] }] }));
    expect(lines(first)[0]).toBe("### Ally AI watch: no new confirmed finding in `run-1`");
    expect(first).toContain(`\n${NO_BASELINE}.\n`);
    expect(first).not.toContain("Nothing new or fixed");
  });
});

describe("page text is inert", () => {
  const HOSTILE = "a | b | Hi @user `x` <!-- hidden --> <img src=x onerror=alert(1)> [click](https://evil.example/a) ![pic](https://evil.example/p.png)\n\n# Heading";
  const text = watchText(
    result({
      runs: [`run ${HOSTILE}`, "run-2"],
      latest: "run-2",
      new: [entry({ element: { role: "button", name: HOSTILE, treePath: `main/button[${HOSTILE}]`, text: HOSTILE }, flowId: HOSTILE }, `folder ${HOSTILE}`)],
      notChecked: [{ ...entry(), reason: HOSTILE }],
      flaky: [entry({ rule: { id: HOSTILE, version: 1 } }, HOSTILE, [present, absent, present])],
      gaps: [{ run: `run ${HOSTILE}`, reason: HOSTILE }],
      trend: [{ criterion: HOSTILE, counts: [null, 1] }],
    }),
  );

  it("mentions nobody", () => {
    expect(text).not.toContain("@");
    expect(text).toContain("＠user");
  });

  it("keeps no backtick of the page's, so no value leaves its code span", () => {
    for (const line of lines(text)) expect(line.split("`").length % 2, line).toBe(1);
  });

  it("adds no HTML, comment, link, image or heading", () => {
    const markdown = outsideCode(text);
    expect(text).not.toContain("<");
    expect(markdown).not.toContain("](");
    expect(markdown).not.toContain("https://");
    expect(markdown).not.toContain("evil.example");
    expect(text).not.toMatch(/^# Heading/m);
  });

  it("adds no column to the trend table", () => {
    const table = lines(text).filter((line) => line.startsWith("| "));
    expect(table).toHaveLength(3);
    // Every row has the criterion and the two runs: three cells, so four unescaped pipes.
    for (const row of table) expect(row.split(/(?<!\\)\|/).length, row).toBe(5);
  });

  it("keeps a run name inert in the quiet line too", () => {
    const quiet = watchText(result({ runs: [HOSTILE, "run-2"], latest: "run-2" }));
    expect(lines(quiet)).toHaveLength(1);
    expect(quiet).not.toContain("@");
    expect(quiet).not.toContain("<");
    expect(quiet.split("`")).toHaveLength(3);
  });
});

describe("nothing secret reaches the text", () => {
  // The page's secrets, in the forms the scrub is meant to catch them in page text, as in pr-text.test.ts.
  const page = `We sent a code to ${EMAIL}. Your code is ${CODE}. password: ${PASSWORD}`;
  const text = watchText(
    result({
      runs: [`run ${TYPED_EMAIL}`, "run-2"],
      latest: "run-2",
      new: [
        entry({ element: { role: "link", name: page, treePath: `main/link[/next?token=${URL_TOKEN}]`, text: `session ${LONG_TOKEN}` } }, `sign up as ${TYPED_EMAIL}`),
        // A long token past the value cap: a cap before the scrub would keep part of it.
        entry({ verdict: "suspected_failure", element: { role: "textbox", name: `${"a ".repeat(50)}${LONG_TOKEN}`, treePath: "main/textbox" } }),
      ],
      notChecked: [{ ...entry(), reason: `audit-1 hit a test failure (otp): the code ${TYPED_CODE} expired; api_key=${LONG_TOKEN}` }],
      flaky: [entry({ element: { role: "textbox", name: page, treePath: "main/textbox[2]" } }, "signup", [present, absent, present])],
      gaps: [{ run: `run ${TYPED_EMAIL}`, reason: `report for ${EMAIL} at /next?token=${URL_TOKEN} isn't valid` }],
    }),
  );
  // Undoes the lookalikes, so a secret that only lost its `@` still counts as leaked.
  const plain = text.replace(/＠/g, "@").replace(/＜/g, "<");

  it("holds none of the secrets, nor a piece of the long token", () => {
    for (const secret of SECRETS) expect(plain.includes(secret), secret).toBe(false);
    expect(plain).not.toContain(LONG_TOKEN.slice(0, 12));
  });

  it("was scrubbed, not emptied", () => {
    for (const mask of ["[email]", "[code]", "[token]", "token=[removed]", "password: [removed]"]) expect(text, mask).toContain(mask);
  });

  it("holds none of them on a quiet night either", () => {
    const quiet = watchText(result({ runs: [`run ${TYPED_EMAIL} ${LONG_TOKEN}`, "run-2"], latest: "run-2" }));
    const quietPlain = quiet.replace(/＠/g, "@");
    for (const secret of SECRETS) expect(quietPlain.includes(secret), secret).toBe(false);
  });
});
