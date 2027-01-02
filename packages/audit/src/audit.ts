// audit(page): judges the view the team's own Playwright page is on now. By default it sends no
// input: it captures the tree and the reading stream over CDP and runs only the checks that one
// view can settle (needs.ts). The opt-in probes (probes.ts) send keyboard input after the view is
// recorded and put focus and scroll back. Everything not run is reported as not_tested with its
// reason. A page that can't be captured gives an environment_error TestFailure, never a finding and
// never a throw.

import type { Frame, Page } from "playwright";
import { observeView, scrubText, stateOf, type ObserveContext } from "@vedilo/capture";
import { CHECKS, judge, type Check, type Judgment } from "@vedilo/judgment";
import type { RuleRegistry } from "@vedilo/kb";
import type { A11ySnapshot, Environment, ObservedScenario, TestFailure } from "@vedilo/shared";
import { knowledge } from "./knowledge.ts";
import { checkModel, startPass, type AuditModel } from "./model.ts";
import { NEED_REASONS, NEEDS, unmetNeed, type Need } from "./needs.ts";
import { addViewFacts, checkProbes, NOT_OFFERED, needsOf, probeNotTested, runProbes, type Probed, type ViewProbe } from "./probes.ts";
import { buildResult, type AuditResult, type NotTested } from "./result.ts";
import { sessionForFolder, type AuditSession } from "./session.ts";
import { reportFolder, type FolderOptions } from "./write.ts";

export interface AuditOptions extends FolderOptions {
  /** The run this call adds to. By default the session of the report folder, named from `name`, the running Playwright Test test and its project; `name` and `dir` are then ignored. */
  session?: AuditSession;
  /**
   * Probes to run after the view is recorded; none by default, and then no input is sent. Each
   * changes the page while it runs, and can fire the page's blur validation or autosave:
   * - "keyboard": Tab through the page (2.4.3, 2.4.7, 2.4.11), then the trap probe (2.1.2) on a
   *   modal dialog that is already open. The trap probe presses Tab, Shift+Tab and Escape, then
   *   Enter and Space on the controls inside, so Escape may close the dialog.
   * - "paste": paste into each empty password or one-time-code field (3.3.8), then empty it again.
   *   It overwrites the clipboard. A field with a value is never probed.
   * - "hover": move the pointer onto up to 20 elements and Tab through up to 20 stops (1.4.13), and
   *   on content that appears press Escape and move the pointer onto it. A page it can't put back
   *   fails the audit.
   * - "widgets": Tab through the page, then press arrows, Home, End and Escape in each tab list,
   *   listbox, ARIA combobox and menu button, and Alt+ArrowDown, ArrowDown or Enter on an opener
   *   (2.1.1, 4.1.2). It never chooses an option or menu item. No rule is judged from it until the
   *   widget rules are in kb/rules. A page it can't put back fails the audit.
   * - "inputs": reach each select, radio group and checkbox (up to 20) with Tab, change it with one
   *   key and put it back with the opposite one (3.2.2, decision #96). A change may submit a form or
   *   load another page, and a page that loads a new document fails the audit. A control no key can
   *   put back (a radio group with nothing checked) is never changed. No rule is judged from it
   *   until its rule is in kb/rules. A page it can't put back fails the audit.
   * Focus is put back by keyboard and the scroll position restored; `result.probes` says whether it worked.
   */
  probes?: readonly ViewProbe[];
  /** Keep screenshots (focus indicators) in the report folder. Off by default: they aren't blurred yet. */
  screenshots?: boolean;
  /**
   * Turn the model passes on for this call: "claude-code" runs the rules that need a model (2.4.6,
   * and 3.3.3 in auditStep) by sending the page's text, scrubbed, to Claude through the claude CLI
   * logged in on this machine. Off by default, and then nothing is sent anywhere. The answers are
   * kept under cassettes/ in the report folder. A call that fails leaves the rule not_tested.
   */
  model?: AuditModel;
}

/** True for a check one view settles on its own, or with a model pass: it is judged on the view, never on a probe's observation. */
const judgedOnView = (check: Check) => NEEDS[check.ruleId]!.every((need) => need === "view" || need === "model");

const CDP_NOTE = "Capture uses the Chrome DevTools Protocol (CDP), which only Chromium has, so Firefox and WebKit don't work. Run this test in a Chromium project.";

export const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.trim();

export const MESSAGES = {
  closed: "the page was closed before or during the audit. Call audit while the page is still open.",
  navigated: "the page navigated while it was being captured. Call audit after the navigation finishes, for example after page.waitForURL or page.waitForLoadState.",
  probeNavigated: "the page navigated during the opt-in probes: a key they pressed may have followed a link or submitted a form. Call audit without that probe on this view.",
  notChromium: (engine: string) => `the page runs in ${engine}. ${CDP_NOTE}`,
  captureFailed: (error: unknown) => {
    const first = firstLine(error);
    return /\bCDP\b|chromium|devtools protocol/i.test(first) ? `the view couldn't be captured (${first}). ${CDP_NOTE}` : `the view couldn't be captured (${first}).`;
  },
};

/** Playwright's and CDP's words for a page whose document went away under a call. */
export const NAVIGATION_ERROR = /execution context was destroyed|because of a navigation|frame was detached|cannot find context with specified id/i;

/** The probe results audit never records: media-frames needs the speech-check probe's times, and audit offers neither. */
const NEVER_RECORDED = new Set<string>(["media-frames"]);

/** Whether a check may ask the model in an audit call: a check that asks only about results audit never records asks nothing (decision #286). */
const asksModel = (check: Check) => check.usesModel === true && !(check.modelOver && check.modelOver.every((kind) => NEVER_RECORDED.has(kind)));

/**
 * The checks an audit call runs with the model off: every check that asks the model nothing here. The
 * parity test judges the harness with these too, so both sides decide this in one place.
 */
export const MODEL_OFF_CHECKS: Check[] = CHECKS.filter((check) => !asksModel(check));

/** The checks to run with what this call can offer, and a not_tested entry for every rule left out. */
export function selectChecks(rules: RuleRegistry, met: ReadonlySet<Need>, checks: readonly Check[] = CHECKS): { run: Check[]; notTested: NotTested[] } {
  const run: Check[] = [];
  const notTested: NotTested[] = [];
  const skip = (ruleId: string, ruleVersion: number, reason: string) => {
    const rule = rules.get(ruleId, ruleVersion);
    if (!rule) throw new Error(`check for ${ruleId} v${ruleVersion}: the rule doesn't exist`);
    notTested.push({ ruleId, ruleVersion, criteria: [...rule.wcag], reason });
  };
  /** Why the rule can't be tested by this call, or undefined when it can (with `check`, the model counts too). */
  const reasonFor = (ruleId: string, check?: Check): string | undefined => {
    // A probe audit never offers (decision #103): not tested, whatever this call offers.
    const notOffered = NOT_OFFERED[ruleId];
    if (notOffered) return notOffered;
    const need = unmetNeed(ruleId, met) ?? (check && asksModel(check) && !met.has("model") ? "model" : undefined);
    return need ? NEED_REASONS[need] : undefined;
  };
  for (const check of checks) {
    const reason = reasonFor(check.ruleId, check);
    if (reason) skip(check.ruleId, check.ruleVersion, reason);
    else run.push(check);
  }
  for (const ruleId of rules.ids()) {
    if (checks.some((check) => check.ruleId === ruleId)) continue;
    skip(ruleId, rules.latest(ruleId)!.version, reasonFor(ruleId) ?? "no check covers this rule yet");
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

/** The environment of the page, with the run state when capture applied one (applyState). */
export async function environmentOf(page: Page): Promise<Environment> {
  const browser = page.context().browser();
  const facts = await page.evaluate(() => {
    const intl = Intl.DateTimeFormat().resolvedOptions();
    return { userAgent: navigator.userAgent, locale: intl.locale, timezone: intl.timeZone, width: innerWidth, height: innerHeight };
  });
  const state = stateOf(page);
  return {
    browser: browser ? `${browser.browserType().name()} ${browser.version()}` : "chromium",
    userAgent: facts.userAgent,
    viewport: page.viewportSize() ?? { width: facts.width, height: facts.height },
    locale: facts.locale,
    timezone: facts.timezone,
    featureFlags: [],
    ...(state ? { state } : {}),
  };
}

/**
 * Judges the current view of `page`, read-only, and adds the call to the test's report folder.
 * Never throws for the page's state; a bug in a check, a missing test name or a folder that can't
 * be written still throws.
 */
export async function audit(page: Page, options: AuditOptions = {}): Promise<AuditResult> {
  const probes = checkProbes(options.probes ?? []);
  const model = checkModel(options.model);
  const session = options.session ?? sessionForFolder(await reportFolder(options));
  const flowId = session.nextFlowId();
  const { result, environment } = await judgeView(page, session, flowId, probes, options.screenshots ?? false, model);
  return session.record(result, environment);
}

async function judgeView(page: Page, session: AuditSession, flowId: string, probes: ViewProbe[], screenshots: boolean, model: AuditModel | undefined): Promise<{ result: AuditResult; environment?: Environment }> {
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
  let probed: Probed | undefined;
  let probing = false;
  try {
    environment = await environmentOf(page);
    const context: ObserveContext = { runId, flowId, scenario: "initial-state", evidence: session.evidenceFor(flowId, { screenshots }), environment, steps: 0 };
    observed = await observeView(page, context, "audit the view as it is");
    await addViewFacts(page, observed.observation);
    // The probes start only from a view recorded whole, with something on it to probe.
    if (probes.length > 0 && !navigated && hasContent(observed.tree.snapshot)) {
      probing = true;
      probed = await runProbes(page, context, observed.tree, probes);
    }
  } catch (error) {
    if (page.isClosed()) return failed(MESSAGES.closed, environment);
    const navigation = navigated || NAVIGATION_ERROR.test(firstLine(error));
    return failed(navigation ? (probing ? MESSAGES.probeNavigated : MESSAGES.navigated) : MESSAGES.captureFailed(error), environment);
  } finally {
    page.off("framenavigated", onNavigation);
  }
  if (page.isClosed()) return failed(MESSAGES.closed, environment);
  if (navigated) return failed(probing ? MESSAGES.probeNavigated : MESSAGES.navigated, environment);

  const { observation } = observed;
  const stepId = observation.context.stepId;
  if (!hasContent(observation.browser.after)) {
    return { result: buildResult({ runId, flowId, stepId, findings: [], coverage: [], notTested: noneTested(rules, "nothing to audit: the page had no content"), empty: true, environment }), environment };
  }
  const pass = startPass(session, model);
  const { run, notTested } = selectChecks(rules, new Set<Need>(["view", ...needsOf(probes), ...pass.needs]));
  // Findings aren't folded across calls: each call is judged on its own observations. The view
  // rules see only the view as it was; the probe rules see only what the probes recorded.
  const onView = judge({ runId, observations: [observation], checks: run.filter(judgedOnView), rules, severity, ...pass.input });
  const onProbes: Judgment = probed
    ? judge({ runId, observations: probed.observations, checks: run.filter((check) => !judgedOnView(check)), rules, severity, ...pass.input })
    : { findings: [], coverage: [], results: [] };
  if (probed) notTested.push(...probeNotTested(rules, run, probed.untested));
  const { judgment, notTested: unanswered } = pass.settle(
    { findings: [...onView.findings, ...onProbes.findings], coverage: [...onView.coverage, ...onProbes.coverage], results: [...onView.results, ...onProbes.results] },
    rules,
  );
  notTested.push(...unanswered);
  const { findings, coverage } = judgment;
  return { result: buildResult({ runId, flowId, stepId, findings, coverage, notTested, environment, ...(probed ? { probes: probed.report } : {}) }), environment };
}
