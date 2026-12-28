// The pull-request text of a comparison (pr-text.ts): section order, suspected collapsed, a rule id
// and an evidence path on each new finding's line, the standing line, page text kept inert, the
// length cap, and the scrub canary with the secrets write.browser.test.ts plants in a page.

import { describe, expect, it } from "vitest";
import { compareReports, STANDING_LINE, type ComparedFinding, type Comparison, type ReportFinding } from "@ally-ai/reporting";
import { NO_BASELINE } from "../src/cli.ts";
import { inert, LIST_LIMIT, MAX_TEXT, NOTHING_CHANGED, PR_MARKER, prText, RENAME_NOTE } from "../src/pr-text.ts";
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

const entry = (overrides: Partial<ReportFinding> = {}, folder = "signup"): ComparedFinding => ({ folder, finding: finding(overrides) });

function comparison(parts: Partial<Comparison> = {}): Comparison {
  const result: Comparison = { baseline: true, new: [], fixed: [], unchanged: [], notChecked: [], noLongerRun: [], foldersGone: [], foldersAdded: [], newConfirmed: 0, fails: false, ...parts };
  result.newConfirmed = result.new.filter(({ finding }) => finding.verdict === "confirmed_failure").length;
  result.fails = result.baseline && result.newConfirmed > 0;
  return result;
}

const lines = (text: string) => text.split("\n");
/** The text with every inline code span taken out: what Markdown would read as Markdown. */
const outsideCode = (text: string) => text.split("\n").map((line) => line.split("`").filter((_part, index) => index % 2 === 0).join("")).join("\n");

describe("prText", () => {
  const full = comparison({
    new: [entry({ verdict: "suspected_failure", rule: { id: "rule.names.descriptive", version: 2 } }), entry(), entry({ verdict: "inconclusive" })],
    fixed: [entry({ rule: { id: "rule.forms.error-text", version: 1 } })],
    notChecked: [{ ...entry({ rule: { id: "rule.focus.visible", version: 3 } }), reason: "audit-1 hit a test failure (captcha): the page asks for a CAPTCHA" }],
    noLongerRun: [entry({ rule: { id: "rule.images.alt", version: 1 } }, "old-test")],
    foldersGone: ["old-test"],
    unchanged: [entry(), entry()],
  });
  const text = prText(full);

  it("starts with the new confirmed finding, with its rule id and evidence path", () => {
    const [title, blank, first] = lines(text);
    expect(title).toBe("### Ally AI: 1 new confirmed finding");
    expect(blank).toBe("");
    expect(first).toMatch(/^- \*\*confirmed\*\* `rule\.forms\.label-present` v1, WCAG `1\.3\.1`, `textbox` \(empty\) at `main\/form\/textbox\[\d+\]` in `signup`, `audit-1`; evidence `ally-ai-report\/signup\/evidence\/audit-1\/run-1\/tree_diff\/view\.json`$/);
  });

  it("collapses the suspected and inconclusive findings, each with its rule id and evidence path", () => {
    const open = text.indexOf("<details><summary>New suspected and inconclusive (2)</summary>");
    const close = text.indexOf("</details>");
    expect(open).toBeGreaterThan(0);
    const inside = text.slice(open, close);
    const items = lines(inside).filter((line) => line.startsWith("- "));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/^- \*\*suspected\*\* `rule\.names\.descriptive` v2,.*; evidence `ally-ai-report\/signup\/evidence\/audit-1\/run-1\/tree_diff\/view\.json`$/);
    expect(items[1]).toMatch(/^- \*\*inconclusive\*\* `rule\.forms\.label-present` v1,.*; evidence `/);
    // GitHub renders Markdown inside <details> only after a blank line.
    expect(inside).toContain("</summary>\n\n- ");
    expect(text.slice(0, open)).not.toContain("suspected**");
  });

  it("orders the sections: new confirmed, suspected, fixed, not checked, no longer run, then the closing lines", () => {
    const at = (needle: string) => {
      const index = text.indexOf(needle);
      expect(index, needle).toBeGreaterThanOrEqual(0);
      return index;
    };
    const order = [
      at("**confirmed** `rule.forms.label-present`"),
      at("<details>"),
      at("**Fixed (1)**"),
      at("**Not checked, so not counted as fixed (1)**"),
      at("**No longer run (2)**"),
      at("2 findings unchanged since the base, not listed."),
      at(RENAME_NOTE),
      at(STANDING_LINE),
      at(PR_MARKER),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toContain("`rule.forms.error-text` v1");
    expect(text).toContain("`rule.focus.visible` v3");
    expect(text).toContain(": `audit-1 hit a test failure (captcha): the page asks for a CAPTCHA`");
    expect(text).toContain("- `old-test`: not in the new run");
    expect(text).toContain("`rule.images.alt` v1");
    expect(text.endsWith(`${STANDING_LINE}\n${PR_MARKER}\n`)).toBe(true);
  });

  it("has the standing line and the marker once each, also when nothing changed", () => {
    const quiet = prText(comparison());
    expect(lines(quiet)[0]).toBe("### Ally AI: no new confirmed finding");
    expect(quiet).toContain(NOTHING_CHANGED);
    expect(quiet).not.toContain(RENAME_NOTE);
    for (const each of [text, quiet]) {
      expect(each.split(STANDING_LINE)).toHaveLength(2);
      expect(each.split(PR_MARKER)).toHaveLength(2);
    }
  });

  it("says when there is no baseline, and still puts the confirmed finding first", () => {
    const first = prText(comparison({ baseline: false, new: [entry({ verdict: "suspected_failure" }), entry()] }));
    expect(lines(first)[0]).toBe(`### Ally AI: 1 new confirmed finding. ${NO_BASELINE}`);
    expect(lines(first)[2]).toMatch(/^- \*\*confirmed\*\* /);
    expect(first).not.toContain(RENAME_NOTE);
  });

  it("marks a finding whose verdict rose, and points to the evidence the run didn't store", () => {
    const rose = prText(comparison({ new: [{ ...entry({ evidence: [{ found: false, kind: "screenshot", ref: "run-1/screenshot/view.png", note: "screenshots are off" }] }), was: "suspected_failure" }] }));
    expect(lines(rose)[2]).toMatch(/^- \*\*confirmed\*\* \(was suspected\) .*; evidence not stored \(`screenshots are off`\)$/);
  });

  it("never points an evidence path out of the report folder", () => {
    const out = prText(comparison({ new: [entry({ evidence: [{ found: true, kind: "tree_diff", ref: "../../../../etc/passwd" }] })] }));
    expect(out).toContain("; evidence outside the report folder");
    expect(out).not.toContain("etc/passwd");
    const custom = prText(comparison({ new: [entry()] }), { reportFolder: "out/a11y/" });
    expect(custom).toContain("evidence `out/a11y/signup/evidence/audit-1/run-1/tree_diff/view.json`");
  });

  it("works on what compareReports returns", () => {
    // compareReports' own tests cover the comparison; this only shows the two fit together.
    expect(prText(compareReports([], []))).toContain(NO_BASELINE);
  });
});

describe("page text is inert", () => {
  const HOSTILE = "Hi @user `x` <!-- ally-ai:pr --> <img src=x onerror=alert(1)> [click](https://evil.example/a) ![pic](https://evil.example/p.png)\n\n# Heading";
  const text = prText(
    comparison({
      new: [entry({ element: { role: "button", name: HOSTILE, treePath: `main/button[${HOSTILE}]`, text: HOSTILE } }, `folder ${HOSTILE}`)],
      notChecked: [{ ...entry(), reason: HOSTILE }],
    }),
  );

  it("mentions nobody", () => {
    expect(text).not.toContain("@user");
    expect(text).not.toContain("@");
    expect(text).toContain("＠user");
  });

  it("keeps no backtick of the page's, so no value leaves its code span", () => {
    for (const line of lines(text)) expect(line.split("`").length % 2, line).toBe(1);
    expect(text).toContain("`Hi ＠user x ＜!-- ally-ai:pr --> ＜img src=x onerror=alert(1)> [click](https://evil.example/a) ![pic](https://evil.example/p.png) # Heading`");
  });

  it("can't forge the marker or add HTML", () => {
    expect(text.split("<!--")).toHaveLength(2);
    expect(text.indexOf(PR_MARKER)).toBe(text.length - PR_MARKER.length - 1);
    expect(text).not.toContain("<img");
    const tags = outsideCode(text).match(/<[^>]*>/g) ?? [];
    expect(new Set(tags)).toEqual(new Set([PR_MARKER]));
  });

  it("renders no link, image or heading of the page's", () => {
    const markdown = outsideCode(text);
    expect(markdown).not.toContain("](");
    expect(markdown).not.toContain("https://");
    expect(markdown).not.toContain("evil.example");
    expect(text).not.toMatch(/^# Heading/m);
  });

  it("folds a value to one line, drops invisible characters and caps its length", () => {
    expect(inert("a\n\nb\tc")).toBe("`a b c`");
    expect(inert("left\u202Eright\u200B")).toBe("`left right`");
    expect(inert("")).toBe("(empty)");
    expect(inert(" ` ")).toBe("(empty)");
    const long = inert("x".repeat(500));
    expect([...long.slice(1, -1)]).toHaveLength(120);
    expect(long.endsWith("…`")).toBe(true);
  });
});

describe("the length cap", () => {
  const many = Array.from({ length: 1500 }, () => entry({ element: { role: "textbox", name: "n".repeat(200), treePath: `main/${"p".repeat(200)}` } }));
  const result = comparison({ new: [...many, entry({ verdict: "suspected_failure" })], fixed: [entry()] });
  const text = prText(result);

  it("stays under GitHub's limit and says how many more are in the report folder", () => {
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    const shown = lines(text).filter((line) => line.startsWith("- ")).length;
    expect(shown).toBeGreaterThan(50);
    expect(shown).toBeLessThan(1500);
    const more = text.match(/…and (\d+) more, not shown here\. Every finding is in the report folder `ally-ai-report`\./);
    expect(more).not.toBeNull();
    expect(shown + Number(more![1])).toBe(1502);
    expect(text.slice(0, text.indexOf("…and"))).not.toContain("<details>");
    expect(text.endsWith(`${STANDING_LINE}\n${PR_MARKER}\n`)).toBe(true);
  });

  it("stops the lists near LIST_LIMIT", () => {
    expect(text.indexOf("…and")).toBeLessThanOrEqual(LIST_LIMIT);
    expect(text.indexOf("…and")).toBeGreaterThan(LIST_LIMIT - 1000);
  });

  it("closes a collapsed section it cuts", () => {
    const suspected = Array.from({ length: 1500 }, () => entry({ verdict: "suspected_failure", element: { role: "textbox", name: "n".repeat(200), treePath: "main/x" } }));
    const cut = prText(comparison({ new: suspected }));
    expect(cut.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(cut.split("<details>")).toHaveLength(2);
    expect(cut.indexOf("</details>")).toBeGreaterThan(cut.lastIndexOf("\n- "));
    expect(cut.indexOf("</details>")).toBeLessThan(cut.indexOf("…and"));
  });
});

describe("nothing secret reaches the text", () => {
  // The page's secrets, in the forms the scrub is meant to catch them in page text: an email and a
  // code in prose, a token in a link's address, a long opaque token, and a labelled password (a
  // typed one is caught by the field's type at capture, which page text doesn't have).
  const page = `We sent a code to ${EMAIL}. Your code is ${CODE}. password: ${PASSWORD}`;
  const text = prText(
    comparison({
      new: [
        entry(
          {
            element: { role: "link", name: page, treePath: `main/link[/next?token=${URL_TOKEN}]`, text: `session ${LONG_TOKEN}` },
            evidence: [{ found: true, kind: "tree_diff", ref: "run-1/tree_diff/view.json" }],
          },
          `sign up as ${TYPED_EMAIL}`,
        ),
        // A long token past the value cap: a cap before the scrub would keep part of it.
        entry({ verdict: "suspected_failure", element: { role: "textbox", name: `${"a ".repeat(50)}${LONG_TOKEN}`, treePath: "main/textbox" } }),
      ],
      notChecked: [{ ...entry(), reason: `audit-1 hit a test failure (otp): the code ${TYPED_CODE} expired; api_key=${LONG_TOKEN}` }],
      foldersGone: [`old ${EMAIL}`],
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
});
