import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Report, ReportFinding } from "@ally-ai/reporting";
import { EXIT, type Output } from "../src/command.ts";
import { MATCH_FOOTER, matchCommand, pageKey, proposeMatches } from "../src/match.ts";
import { REFERENCE_SET_FORMAT } from "../src/reference.ts";
import { AUDIT_RUN_ID, FAKE_TOKEN, finding, report, tempDir, vendor, vendorIssue } from "./helpers.ts";

/** The helper's report, with a second page (fixture "pricing") so a finding can be on another page. */
function twoPageReport(findings: ReportFinding[], inconclusive: ReportFinding[] = []): Report {
  const base = report(findings, inconclusive);
  const plan = base.run.plans[0]!;
  if (plan.plan.status !== "recorded") throw new Error("the helper's plan is recorded");
  base.run.plans.push({ fixture: "pricing", plan: { status: "recorded", value: { ...plan.plan.value, targetUrl: "https://example.test/pricing" } } });
  return base;
}

const SIGN_UP = "https://example.test/sign-up";
/** A vendor issue on the sign-up page's "Full name" textbox under 1.3.1: what the helper's finding is. */
const onFullName = (id: string, overrides: Parameters<typeof vendorIssue>[0] = {}) =>
  vendorIssue({ id, criteria: ["1.3.1"], where: { page: SIGN_UP, element: { role: "textbox", name: "Full name" } }, evidence: undefined, ...overrides });

describe("pageKey", () => {
  it("compares origin, path and query, without the fragment, a trailing slash or the host's case", () => {
    expect(pageKey("https://Example.test/sign-up/#form")).toBe("https://example.test/sign-up");
    expect(pageKey(" https://example.test/sign-up?plan=pro ")).toBe("https://example.test/sign-up?plan=pro");
    expect(pageKey("https://example.test")).toBe("https://example.test/");
    expect(pageKey("https://example.test/a")).not.toBe(pageKey("https://example.test/b"));
  });

  it("is null for anything but an http or https URL", () => {
    for (const value of ["Sign-up page after pressing Create account", "file:///tmp/page.html", "javascript:alert(1)", ""]) expect(pageKey(value)).toBeNull();
  });
});

describe("proposeMatches", () => {
  it("proposes the one finding on the same page, role and name that shares a criterion", () => {
    const audit = vendor([onFullName("V-1", { criteria: ["4.1.2", "1.3.1"], where: { page: `${SIGN_UP}/#top`, element: { role: "Textbox", name: "  full   NAME " } } })]);
    const matches = proposeMatches(twoPageReport([finding()]), audit);
    expect(matches.proposed).toEqual([{ vendorId: "V-1", findingId: "run-1-f1", criteria: ["1.3.1"], element: 'Textbox "  full   NAME "' }]);
    expect(matches).toMatchObject({ several: [], shared: [], pageNotUrl: [], none: [], alreadyMatched: [] });
  });

  it("leaves a vendor issue that two findings fit unmatched and lists both", () => {
    const matches = proposeMatches(twoPageReport([finding(), finding({ id: "run-1-f2", stepId: "s2" })]), vendor([onFullName("V-1")]));
    expect(matches.proposed).toEqual([]);
    expect(matches.several).toEqual([{ vendorId: "V-1", findingIds: ["run-1-f1", "run-1-f2"] }]);
  });

  it("leaves a finding that is the one fit of two vendor issues unmatched for both", () => {
    const matches = proposeMatches(twoPageReport([finding()]), vendor([onFullName("V-1"), onFullName("V-2")]));
    expect(matches.proposed).toEqual([]);
    expect(matches.shared).toEqual([{ findingId: "run-1-f1", vendorIds: ["V-1", "V-2"] }]);
  });

  it("proposes no match on a different page", () => {
    const onPricing = finding({ id: "run-1-f2", fixture: "pricing" });
    const matches = proposeMatches(twoPageReport([onPricing]), vendor([onFullName("V-1")]));
    expect(matches.proposed).toEqual([]);
    expect(matches.none).toEqual(["V-1"]);
    // The same finding fits once the vendor issue names its page.
    expect(proposeMatches(twoPageReport([onPricing]), vendor([onFullName("V-1", { where: { page: "https://example.test/pricing", element: { role: "textbox", name: "Full name" } } })])).proposed).toHaveLength(1);
  });

  it("proposes no match on another element, on no shared criterion, or with an element on one side only", () => {
    const report = twoPageReport([finding()]);
    const audit = vendor([
      onFullName("V-1", { where: { page: SIGN_UP, element: { role: "textbox", name: "Email" } } }),
      onFullName("V-2", { where: { page: SIGN_UP, element: { role: "combobox", name: "Full name" } } }),
      onFullName("V-3", { criteria: ["2.4.7"] }),
      onFullName("V-4", { where: { page: SIGN_UP } }),
    ]);
    expect(proposeMatches(report, audit)).toMatchObject({ proposed: [], none: ["V-1", "V-2", "V-3", "V-4"] });
  });

  it("matches an issue about the page as a whole to a finding with no element", () => {
    const pageLevel = finding({ id: "run-1-f3", element: undefined, criteria: [{ id: "2.4.2", title: "Page Titled", level: "A" }] });
    const matches = proposeMatches(twoPageReport([finding(), pageLevel]), vendor([onFullName("V-1", { criteria: ["2.4.2"], where: { page: SIGN_UP } })]));
    expect(matches.proposed).toEqual([{ vendorId: "V-1", findingId: "run-1-f3", criteria: ["2.4.2"], element: null }]);
  });

  it("lists a vendor issue whose page is not a URL instead of guessing its page", () => {
    const matches = proposeMatches(twoPageReport([finding()]), vendor([onFullName("V-1", { where: { page: "Sign-up page", element: { role: "textbox", name: "Full name" } } })]));
    expect(matches).toMatchObject({ proposed: [], pageNotUrl: ["V-1"] });
  });

  it("considers inconclusive results, and keeps a finding Or already matched away from other issues", () => {
    const inconclusive = finding({ id: "run-1-i1", verdict: "inconclusive" });
    const matches = proposeMatches(twoPageReport([finding()], [inconclusive]), vendor([onFullName("V-1", { matchedFindingId: "run-1-f1" }), onFullName("V-2")]));
    expect(matches.alreadyMatched).toEqual([{ vendorId: "V-1", findingId: "run-1-f1" }]);
    expect(matches.proposed).toEqual([{ vendorId: "V-2", findingId: "run-1-i1", criteria: ["1.3.1"], element: 'textbox "Full name"' }]);
  });

  it("matches nothing to a finding whose plan wasn't recorded", () => {
    const base = twoPageReport([finding()]);
    base.run.plans[0] = { fixture: "sign-up", plan: { status: "not_recorded" } } as unknown as Report["run"]["plans"][number];
    expect(proposeMatches(base, vendor([onFullName("V-1")])).none).toEqual(["V-1"]);
  });
});

// ----- the command --------------------------------------------------------------------------

function buffer(): Output & { lines: string[] } {
  const lines: string[] = [];
  return { lines, out: (line) => lines.push(`out: ${line}`), err: (line) => lines.push(`err: ${line}`) };
}

describe("adjudicate match", () => {
  it("prints the proposals per page, the ids as they are and every other string scrubbed, and writes nothing", async () => {
    const folder = tempDir();
    const findingId = `${AUDIT_RUN_ID}-0123456789ab`;
    writeFileSync(join(folder, "report.json"), JSON.stringify(twoPageReport([finding({ id: findingId, element: { role: "textbox", name: `Full name ${FAKE_TOKEN}`, treePath: "main/form/textbox" } }), finding({ id: "run-1-f2", fixture: "pricing" })])));
    const audit = vendor([
      onFullName("V-1", { where: { page: SIGN_UP, element: { role: "textbox", name: `Full name ${FAKE_TOKEN}` } } }),
      onFullName("V-2", { where: { page: "Pricing page", element: { role: "textbox", name: "Full name" } } }),
      onFullName("V-3", { criteria: ["2.4.7"] }),
    ]);
    writeFileSync(join(folder, "audit.json"), JSON.stringify(audit));
    const index = join(folder, "reference-set.json");
    writeFileSync(index, JSON.stringify({ format: REFERENCE_SET_FORMAT, pages: [{ label: "Demo shop, reviewed by tester@example.test", source: "published-demo", audit: "audit.json", report: "report.json" }] }));
    const before = readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]);

    const output = buffer();
    expect(await matchCommand([index], output)).toBe(EXIT.ok);
    expect(output.lines).toEqual([
      "out: Demo shop, reviewed by [email]: 3 issues in the audit, 2 findings in the report",
      `out:   Proposed: V-1 is ${findingId} (1.3.1, textbox "Full name [token]")`,
      "out:   Not matched, the page is not a URL: V-2",
      "out:   No finding fits: V-3",
      "out: ",
      `out: ${MATCH_FOOTER}`,
    ]);
    expect(output.lines.join("\n")).not.toContain(FAKE_TOKEN);
    expect(readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")])).toEqual(before);
  });

  it("refuses a broken page before printing anything, and exits 2 for a usage error", async () => {
    const folder = tempDir();
    writeFileSync(join(folder, "audit.json"), JSON.stringify({ format: "ally-ai.vendor-issues/v1", issues: [], extra: true }));
    writeFileSync(join(folder, "report.json"), JSON.stringify(twoPageReport([finding()])));
    const index = join(folder, "reference-set.json");
    writeFileSync(index, JSON.stringify({ format: REFERENCE_SET_FORMAT, pages: [{ label: "Demo", source: "vendor", audit: "audit.json", report: "report.json" }] }));
    const refused = buffer();
    expect(await matchCommand([index], refused)).toBe(EXIT.refused);
    expect(refused.lines).toEqual([`err: The human audit file ${join(folder, "audit.json")} is not valid: (file): Unrecognized key: "extra"`]);

    for (const args of [[], [index, index], ["--page"]]) {
      const usage = buffer();
      expect(await matchCommand(args, usage)).toBe(EXIT.usage);
      expect(usage.lines.at(-1)).toBe("err: usage: npm run adjudicate -- match <reference-set.json>");
    }
  });
});
