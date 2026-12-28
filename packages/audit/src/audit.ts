// audit(page): judges the view the team's own Playwright page is on now. It sends no input: it
// captures the tree and the reading stream over CDP and runs only the checks that one view can
// settle (needs.ts). Everything else is reported as not_tested with its reason. A page that can't
// be captured gives an environment_error TestFailure, never a finding and never a throw.

import type { Frame, Page } from "playwright";
import { observeView, scrubText, type ObserveContext } from "@ally-ai/capture";
import { CHECKS, judge, type Check } from "@ally-ai/judgment";
import type { RuleRegistry } from "@ally-ai/kb";
import type { A11ySnapshot, Environment, ObservedScenario, TestFailure } from "@ally-ai/shared";
import { knowledge } from "./knowledge.ts";
import { NEED_REASONS, unmetNeed, type Need } from "./needs.ts";
import { buildResult, type AuditResult, type NotTested } from "./result.ts";
import { sessionForFolder, type AuditSession } from "./session.ts";
import { reportFolder, type FolderOptions } from "./write.ts";

export interface AuditOptions extends FolderOptions {
  /** The run this call adds to. By default the session of the report folder, named from `name`, the running Playwright Test test and its project; `name` and `dir` are then ignored. */
  session?: AuditSession;
}

/** What a read-only view audit can offer. */
const VIEW_ONLY: ReadonlySet<Need> = new Set(["view"]);

const CDP_NOTE = "Capture uses the Chrome DevTools Protocol (CDP), which only Chromium has, so Firefox and WebKit don't work. Run this test in a Chromium project.";

export const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.trim();

export const MESSAGES = {
  closed: "the page was closed before or during the audit. Call audit while the page is still open.",
  navigated: "the page navigated while it was being captured. Call audit after the navigation finishes, for example after page.waitForURL or page.waitForLoadState.",
  notChromium: (engine: string) => `the page runs in ${engine}. ${CDP_NOTE}`,
  captureFailed: (error: unknown) => {
    const first = firstLine(error);
    return /\bCDP\b|chromium|devtools protocol/i.test(first) ? `the view couldn't be captured (${first}). ${CDP_NOTE}` : `the view couldn't be captured (${first}).`;
  },
};

/** Playwright's and CDP's words for a page whose document went away under a call. */
export const NAVIGATION_ERROR = /execution context was destroyed|because of a navigation|frame was detached|cannot find context with specified id/i;

/** The checks to run with what this call can offer, and a not_tested entry for every rule left out. */
export function selectChecks(rules: RuleRegistry, met: ReadonlySet<Need>, checks: readonly Check[] = CHECKS): { run: Check[]; notTested: NotTested[] } {
  const run: Check[] = [];
  const notTested: NotTested[] = [];
  const skip = (ruleId: string, ruleVersion: number, reason: string) => {
    const rule = rules.get(ruleId, ruleVersion);
    if (!rule) throw new Error(`check for ${ruleId} v${ruleVersion}: the rule doesn't exist`);
    notTested.push({ ruleId, ruleVersion, criteria: [...rule.wcag], reason });
  };
  for (const check of checks) {
    const need = unmetNeed(check.ruleId, met) ?? (check.usesModel && !met.has("model") ? "model" : undefined);
    if (need) skip(check.ruleId, check.ruleVersion, NEED_REASONS[need]);
    else run.push(check);
  }
  for (const ruleId of rules.ids()) {
    if (checks.some((check) => check.ruleId === ruleId)) continue;
    const need = unmetNeed(ruleId, met);
    skip(ruleId, rules.latest(ruleId)!.version, need ? NEED_REASONS[need] : "no check covers this rule yet");
  }
  return { run, notTested };
}

/** Every rule as not_tested for one reason: the call ran nothing. */
export function noneTested(rules: RuleRegistry, reason: string, checks: readonly Check[] = CHECKS): NotTested[] {
  return rules.ids().map((ruleId) => {
    const version = checks.find((check) => check.ruleId === ruleId)?.ruleVersion ?? rules.latest(ruleId)!.version;
    return { ruleId, ruleVersion: version, criteria: [...rules.get(ruleId, version)!.wcag], reason };
  });
}

/** The result of a call that couldn't run: an environment_error TestFailure, and every rule not tested. */
export function failedResult(rules: RuleRegistry, call: { runId: string; flowId: string; scenario: ObservedScenario }, detail: string): AuditResult {
  const stepId = "s1"; // nothing was judged, so the call has only its first step
  const testFailure: TestFailure = { runId: call.runId, flowId: call.flowId, stepId, reason: "environment_error", detail: scrubText(detail), evidence: [] };
  return buildResult({ ...call, stepId, findings: [], coverage: [], notTested: noneTested(rules, "the audit couldn't run"), testFailure });
}

/** The browser engine's name, or undefined when the page's context has no browser object (a persistent context). */
export function engineOf(page: Page): string | undefined {
  return page.context().browser()?.browserType().name();
}

const STRUCTURAL_ROLES = new Set(["RootWebArea", "WebArea", "generic", "none", "presentation", "StaticText", "LineBreak"]);

/** True when the view holds anything to judge: text, a name, a focusable element or a non-structural role. */
export function hasContent(snapshot: A11ySnapshot): boolean {
  return snapshot.order.some((key) => {
    if (key === snapshot.rootKey) return false;
    const node = snapshot.nodes[key]!;
    return node.name.trim() !== "" || (node.text ?? "").trim() !== "" || node.states.focusable === true || !STRUCTURAL_ROLES.has(node.role);
  });
}

export async function environmentOf(page: Page): Promise<Environment> {
  const browser = page.context().browser();
  const facts = await page.evaluate(() => {
    const intl = Intl.DateTimeFormat().resolvedOptions();
    return { userAgent: navigator.userAgent, locale: intl.locale, timezone: intl.timeZone, width: innerWidth, height: innerHeight };
  });
  return {
    browser: browser ? `${browser.browserType().name()} ${browser.version()}` : "chromium",
    userAgent: facts.userAgent,
    viewport: page.viewportSize() ?? { width: facts.width, height: facts.height },
    locale: facts.locale,
    timezone: facts.timezone,
    featureFlags: [],
  };
}

/**
 * Judges the current view of `page`, read-only, and adds the call to the test's report folder.
 * Never throws for the page's state; a bug in a check, a missing test name or a folder that can't
 * be written still throws.
 */
export async function audit(page: Page, options: AuditOptions = {}): Promise<AuditResult> {
  const session = options.session ?? sessionForFolder(await reportFolder(options));
  const flowId = session.nextFlowId();
  const { result, environment } = await judgeView(page, session, flowId);
  return session.record(result, environment);
}

async function judgeView(page: Page, session: AuditSession, flowId: string): Promise<{ result: AuditResult; environment?: Environment }> {
  const { runId } = session;
  const { rules, severity } = knowledge();
  const failed = (detail: string, environment?: Environment) => ({ result: failedResult(rules, { runId, flowId, scenario: "initial-state" }, detail), ...(environment ? { environment } : {}) });

  const engine = engineOf(page);
  if (engine !== undefined && engine !== "chromium") return failed(MESSAGES.notChromium(engine));
  if (page.isClosed()) return failed(MESSAGES.closed);

  // A navigation of the main frame between the start and the end of capture voids the view.
  let navigated = false;
  const onNavigation = (frame: Frame) => {
    if (frame === page.mainFrame()) navigated = true;
  };
  page.on("framenavigated", onNavigation);
  let environment: Environment | undefined;
  let observed: Awaited<ReturnType<typeof observeView>>;
  try {
    environment = await environmentOf(page);
    const context: ObserveContext = { runId, flowId, scenario: "initial-state", evidence: session.evidenceFor(flowId), environment, steps: 0 };
    observed = await observeView(page, context, "audit the view as it is");
  } catch (error) {
    if (page.isClosed()) return failed(MESSAGES.closed, environment);
    return failed(navigated || NAVIGATION_ERROR.test(firstLine(error)) ? MESSAGES.navigated : MESSAGES.captureFailed(error), environment);
  } finally {
    page.off("framenavigated", onNavigation);
  }
  if (page.isClosed()) return failed(MESSAGES.closed, environment);
  if (navigated) return failed(MESSAGES.navigated, environment);

  const { observation } = observed;
  const stepId = observation.context.stepId;
  if (!hasContent(observation.browser.after)) {
    return { result: buildResult({ runId, flowId, stepId, findings: [], coverage: [], notTested: noneTested(rules, "nothing to audit: the page had no content"), empty: true }), environment };
  }
  const { run, notTested } = selectChecks(rules, VIEW_ONLY);
  // Findings aren't folded across calls: each call is judged on its own observation.
  const { findings, coverage } = judge({ runId, observations: [observation], checks: run, rules, severity });
  return { result: buildResult({ runId, flowId, stepId, findings, coverage, notTested }), environment };
}
