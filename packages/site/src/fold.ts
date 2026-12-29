// The fold across pages (decision 0043, point 7; decision 0060). judge() already folds one page's
// results into one finding per rule, criteria and element (or page-wide scenario). A site run judges
// each page apart, so a defect of a template's shared header comes back once per page. Here those
// findings become one finding per template, rule, criteria, component and verdict, with `pages`
// listing every page it was seen on, each once, in crawl order. A finding on pages of two templates
// stays two findings, one per template, and so does one confirmed on some pages and only suspected or
// inconclusive on others: a finding's verdict holds on every page it names. A finding that already
// names its pages (a site check's, from judgeSite) is about pages compared, not one page, so it is
// passed through as it came; runSite sends none today (judge sets no `pages`, and judgeSite's
// findings go to `siteFindings`), and the pass-through is there for K8, which moves them here.

import { createHash } from "node:crypto";
import type { Finding, Severity } from "@ally-ai/shared";

/** One judged page of a site run, in crawl order. */
export interface JudgedPage {
  page: string;
  template: string;
  /** judge()'s findings for the page. */
  findings: readonly Finding[];
  /** The scenario of each flow of the page's plan, so a page-wide finding is keyed by scenario, as judge() keys it. */
  scenarios: Readonly<Record<string, string>>;
}

const SEVERITY: Record<Severity, number> = { minor: 0, moderate: 1, serious: 2, critical: 3 };

const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

/**
 * The component a finding is about, as judge() groups it: the element's semantic key, or the
 * scenario for a page-wide finding. A semantic key is a hash of the element's role, label, index and
 * structural ancestors (capture's keys.ts), none of which is page text outside those ancestors, so a
 * shared header's element has one key on every page of a template (measured in the 50-page test).
 */
export function componentKey(finding: Finding, scenarios: Readonly<Record<string, string>>): string {
  if (finding.element) return `element:${finding.element.semanticKey}`;
  return `page:${scenarios[finding.flowId] ?? finding.flowId}`;
}

/** The fold key: template, rule, criteria, component and verdict. */
export function foldKey(template: string, finding: Finding, scenarios: Readonly<Record<string, string>>): string {
  return [template, finding.rule.id, finding.wcag.join("+"), componentKey(finding, scenarios), finding.verdict].join("|");
}

/**
 * Folds per-page findings into one finding per template, rule, criteria, component and verdict. The
 * group's first page in crawl order supplies the flow, step, element and text; evidence and
 * assumptions are pooled, each once; the severity is the highest of the group. Each folded finding gets
 * an id from its key, so the same defect gets the same id in every run of the same crawl. Findings
 * that already name their pages come after the folded ones, unchanged.
 */
export function foldFindings(runId: string, pages: readonly JudgedPage[]): Finding[] {
  const groups = new Map<string, { page: string; finding: Finding }[]>();
  const passed: Finding[] = [];
  for (const { page, template, findings, scenarios } of pages) {
    for (const finding of findings) {
      if (finding.pages !== undefined) {
        passed.push(finding);
        continue;
      }
      const key = foldKey(template, finding, scenarios);
      const group = groups.get(key);
      if (group) group.push({ page, finding });
      else groups.set(key, [{ page, finding }]);
    }
  }
  return [...[...groups].map(([key, group]) => foldGroup(runId, key, group)), ...passed];
}

function foldGroup(runId: string, key: string, group: { page: string; finding: Finding }[]): Finding {
  const lead = group[0]!.finding;
  const seen = new Set<string>();
  const evidence = group
    .flatMap(({ finding }) => finding.evidence)
    .filter((ref) => (seen.has(`${ref.kind}:${ref.ref}`) ? false : (seen.add(`${ref.kind}:${ref.ref}`), true)));
  const severity = group.map(({ finding }) => finding.severity).reduce((most, next) => (SEVERITY[next] > SEVERITY[most] ? next : most));
  return {
    ...lead,
    id: `${runId}-${shortHash(key)}`,
    runId,
    evidence,
    assumptions: [...new Set(group.flatMap(({ finding }) => finding.assumptions))],
    severity,
    pages: [...new Set(group.map(({ page }) => page))],
  };
}
