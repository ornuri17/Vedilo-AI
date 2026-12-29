// judgeSite: the site checks over every fetched page of a crawl (decision 0043, point 6; decision
// 0044). Each result that isn't a pass becomes one finding, with the pages it is about in
// `Finding.pages`. Findings are checked in code before they leave: the shared schema, at least one
// evidence reference, a confidence in 0..1, and never a verdict above suspected_failure. The rules
// are placeholders until K8 (PLACEHOLDER_SITE_RULES), so validateFinding, which needs a rule in
// kb/rules and a phase 1 criterion, can't check them yet.

import { createHash } from "node:crypto";
import { findingSchema, type Finding } from "@ally-ai/shared";
import { consistentIdentification, consistentNavigation } from "./consistent.ts";
import { consistentHelp } from "./help.ts";
import { PLACEHOLDER_SITE_RULES, type SiteCheck, type SiteCheckResult, type SiteInput, type SiteRuleStandIn, type SiteView } from "./types.ts";
import { multipleWays } from "./ways.ts";

/** The four site checks. Not in CHECKS and not in the rule loader: their rules don't exist yet (K8 registers them). */
export const SITE_CHECKS: SiteCheck[] = [consistentNavigation, consistentIdentification, consistentHelp, multipleWays];

/** The flow and step a site finding names: it is about pages compared, not a step of one flow. */
export const SITE_FLOW_ID = "site";
export const SITE_STEP_ID = "compare-pages";

export interface SiteJudgeInput extends SiteInput {
  /** Defaults to SITE_CHECKS. */
  checks?: SiteCheck[];
}

export interface SiteJudgment {
  findings: Finding[];
  /** Every verdict, passes included. */
  results: SiteCheckResult[];
}

const ALLOWED = new Set(["pass", "suspected_failure", "inconclusive"]);
const RULES = new Map<string, SiteRuleStandIn>(Object.values(PLACEHOLDER_SITE_RULES).map((rule) => [`${rule.id}@${rule.version}`, rule]));

/** The pages as the checks see them. Throws on input the crawl can't produce: a programming error, never a verdict. */
export function siteView({ pages, truncated }: SiteInput): SiteView {
  const fetched = pages.flatMap(({ page, links, evidence, search }) => {
    if (!page.fetched) {
      if (links !== undefined || evidence !== undefined) throw new Error(`site page ${page.id} wasn't fetched, so it has no links or evidence`);
      return [];
    }
    if (links === undefined) throw new Error(`site page ${page.id} was fetched but has no link facts`);
    if (!evidence || evidence.length === 0) throw new Error(`site page ${page.id} was fetched but has no evidence reference`);
    return [{ id: page.id, links, evidence, search: search ?? false }];
  });
  const ids = new Set<string>();
  for (const { page } of pages) {
    if (ids.has(page.id)) throw new Error(`site page ${page.id} is listed twice`);
    ids.add(page.id);
  }
  if (fetched.length === 0) throw new Error("judgeSite needs at least one fetched page");
  return { fetched, pages: pages.map(({ page }) => page), truncated: truncated || pages.some(({ page }) => page.notFetchedReason === "cap") };
}

const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

/** Throws when a check returns what the site contract doesn't allow. */
function assertContract(check: SiteCheck, result: SiteCheckResult, site: SiteView): void {
  const where = `${check.ruleId} v${check.ruleVersion}`;
  if (result.ruleId !== check.ruleId || result.ruleVersion !== check.ruleVersion) throw new Error(`${where} returned a result for ${result.ruleId}`);
  if (!ALLOWED.has(result.verdict)) throw new Error(`${where} returned ${result.verdict}: site checks are capped at suspected_failure`);
  if (!check.emits.includes(result.verdict)) throw new Error(`${where} returned ${result.verdict}, which it doesn't declare`);
  if (result.criteria.length !== 1 || result.criteria[0] !== check.criterion) throw new Error(`${where} returned criteria ${result.criteria.join(", ")}, not ${check.criterion}`);
  const fetched = new Set(site.fetched.map((page) => page.id));
  if (result.pages.length === 0 || result.pages.some((page) => !fetched.has(page))) throw new Error(`${where} named pages ${result.pages.join(", ")}, not fetched pages`);
}

/** Runs the site checks over a crawl and returns a finding for every result that isn't a pass. */
export function judgeSite(input: SiteJudgeInput): SiteJudgment {
  const site = siteView(input);
  const results: SiteCheckResult[] = [];
  const findings: Finding[] = [];
  for (const check of input.checks ?? SITE_CHECKS) {
    const rule = RULES.get(`${check.ruleId}@${check.ruleVersion}`);
    if (!rule) throw new Error(`site check ${check.ruleId} v${check.ruleVersion}: the rule doesn't exist`);
    for (const result of check.run(site)) {
      assertContract(check, result, site);
      results.push(result);
      if (result.verdict === "pass") continue;
      const finding: Finding = {
        id: `${input.runId}-${shortHash([result.ruleId, result.criteria.join("+"), result.subject].join("|"))}`,
        runId: input.runId,
        flowId: SITE_FLOW_ID,
        stepId: SITE_STEP_ID,
        rule: { id: rule.id, version: rule.version },
        wcag: result.criteria,
        verdict: result.verdict,
        evidenceStrength: result.strength,
        ruleApplicationConfidence: result.confidence,
        expected: result.expected,
        observed: result.observed,
        evidence: result.evidence,
        assumptions: result.assumptions,
        limitations: [...rule.limitations],
        severity: rule.severity,
        pages: result.pages,
      };
      findings.push(checked(finding));
    }
  }
  const ids = new Set<string>();
  for (const finding of findings) {
    if (ids.has(finding.id)) throw new Error(`judgeSite produced finding id ${finding.id} twice`);
    ids.add(finding.id);
  }
  return { findings, results };
}

/** The checks validateFinding makes that need no rule file; the rest wait for K8's rules. */
function checked(finding: Finding): Finding {
  const problems: string[] = [];
  const parsed = findingSchema.safeParse(finding);
  if (!parsed.success) problems.push(...parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`));
  if (finding.evidence.length === 0) problems.push("a finding must reference at least one EvidenceRef");
  if (!(finding.ruleApplicationConfidence >= 0 && finding.ruleApplicationConfidence <= 1)) problems.push("ruleApplicationConfidence must be between 0 and 1");
  if (finding.verdict === "confirmed_failure") problems.push("site findings are capped at suspected_failure");
  if (problems.length > 0) throw new Error(`judgeSite produced an invalid finding for ${finding.rule.id}: ${problems.join("; ")}`);
  return finding;
}
