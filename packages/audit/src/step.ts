// auditStep(page, act): judges an action the team's own test performs. It records the view before,
// runs `act` once, records the view after once the step settles, and judges the step: error text and
// its association, status messages, a later step asking again, and, with via: "keyboard", where
// focus went. The step is the team's team-step scenario, judged as a submit attempt (decision 0016).
// It sends no input of its own unless `probes` asks for it. An `act` that throws passes its error
// through unchanged and records nothing.

import type { Page } from "playwright";
import { observeStep, type ObserveContext, type StepVia } from "@ally-ai/capture";
import { erroredFields, judge, probesOf, type Check, type CheckResult } from "@ally-ai/judgment";
import type { RuleRegistry } from "@ally-ai/kb";
import { TEAM_STEP, type Environment, type Observation } from "@ally-ai/shared";
import { engineOf, environmentOf, failedResult, firstLine, hasContent, MESSAGES, NAVIGATION_ERROR, noneTested, selectChecks, type AuditOptions } from "./audit.ts";
import { knowledge } from "./knowledge.ts";
import { checkModel, startPass } from "./model.ts";
import type { ViewProbe } from "./probes.ts";
import type { Need } from "./needs.ts";
import { buildResult, type AuditResult, type NotTested } from "./result.ts";
import { sessionForFolder } from "./session.ts";
import { reportFolder } from "./write.ts";

/**
 * Probes auditStep may run on the team's page, each of which sends input:
 * - keyboard: press Enter on each error-summary link the step added, to see where it moves focus.
 */
export type AuditProbe = Extract<ViewProbe, "keyboard">;

export interface AuditStepOptions extends AuditOptions {
  /**
   * How `act` performs the step. "keyboard" vouches that it acts by keyboard on the element focused
   * before it; only then is where focus goes after the step judged (2.4.3). "pointer", and leaving it
   * out, record no keyboard fact.
   */
  via?: StepVia;
  /** Probes to run; none by default. */
  probes?: readonly AuditProbe[];
}

export const STEP_INTENT = "audit the step the test performs";

/** Why error-associated wasn't run for a field: its summary link was found and not followed. */
export const UNFOLLOWED_LINK_REASON =
  "an error summary links to a field in error, and following the link needs the opt-in keyboard probe (probes: [\"keyboard\"]), which presses Enter on it";

const ERROR_ASSOCIATED = "rule.forms.error-associated";

/** What the recorded step offers the checks. */
function needsMet(observation: Observation): Set<Need> {
  const met = new Set<Need>(["view", "step"]);
  if (probesOf(observation, "activation").at(-1)?.via === "keyboard") met.add("keyboard-focus");
  return met;
}

/** error-associated as not tested when a field in error has a summary link that wasn't followed and the check gave it no verdict. */
function unfollowedLinks(observation: Observation, checks: readonly Check[], results: readonly CheckResult[], rules: RuleRegistry): NotTested[] {
  const check = checks.find((candidate) => candidate.ruleId === ERROR_ASSOCIATED);
  if (!check) return [];
  const errored = new Set(erroredFields(observation).map((field) => field.key));
  const judged = new Set(results.filter((result) => result.ruleId === ERROR_ASSOCIATED && result.element).map((result) => result.element!.key));
  const left = probesOf(observation, "summary-link").some((probe) => probe.skipped && errored.has(probe.targetKey) && !judged.has(probe.targetKey));
  if (!left) return [];
  const rule = rules.get(check.ruleId, check.ruleVersion)!;
  return [{ ruleId: rule.id, ruleVersion: rule.version, criteria: [...rule.wcag], reason: UNFOLLOWED_LINK_REASON }];
}

/**
 * Records the view, runs `act`, records the view after it and judges the step, adding the call to
 * the test's report folder. `act` runs exactly once, also when the page can't be captured (the
 * result is then an environment_error TestFailure). An error from `act` is rethrown unchanged and
 * nothing is recorded. A bug in a check, a missing test name or a folder that can't be written throws.
 */
export async function auditStep(page: Page, act: () => unknown, options: AuditStepOptions = {}): Promise<AuditResult> {
  const model = checkModel(options.model);
  const session = options.session ?? sessionForFolder(await reportFolder(options));
  const { rules, severity } = knowledge();
  const { runId } = session;
  let flowId: string | undefined;
  const takeFlowId = () => (flowId ??= session.nextFlowId());
  const failed = (detail: string, environment?: Environment) =>
    session.record(failedResult(rules, { runId, flowId: takeFlowId(), scenario: TEAM_STEP }, detail), environment);

  const engine = engineOf(page);
  if (engine !== undefined && engine !== "chromium") {
    await act();
    return failed(MESSAGES.notChromium(engine));
  }
  if (page.isClosed()) {
    await act();
    return failed(MESSAGES.closed);
  }

  let started = false;
  let thrown: { error: unknown } | undefined;
  const run = async () => {
    started = true;
    try {
      await act();
    } catch (error) {
      thrown = { error };
      throw error;
    }
  };
  let environment: Environment | undefined;
  let observation: Observation;
  try {
    environment = await environmentOf(page);
    const known = environment;
    const contextFor = (): ObserveContext => {
      const id = takeFlowId();
      return { runId, flowId: id, scenario: TEAM_STEP, evidence: session.evidenceFor(id, { screenshots: options.screenshots }), environment: known, steps: 0 };
    };
    ({ observation } = await observeStep(page, run, contextFor, { via: options.via, followSummaryLinks: options.probes?.includes("keyboard") ?? false, intent: STEP_INTENT }));
  } catch (error) {
    if (thrown) throw thrown.error;
    // The page couldn't be captured before the step: still perform it, as the test expects.
    if (!started) await act();
    if (page.isClosed()) return failed(MESSAGES.closed, environment);
    return failed(NAVIGATION_ERROR.test(firstLine(error)) ? MESSAGES.navigated : MESSAGES.captureFailed(error), environment);
  }

  const stepId = observation.context.stepId;
  const call = { runId, flowId: takeFlowId(), stepId, scenario: TEAM_STEP } as const;
  if (!hasContent(observation.browser.after)) {
    return session.record(buildResult({ ...call, findings: [], coverage: [], notTested: noneTested(rules, "nothing to audit: the page had no content after the step"), empty: true }), environment);
  }
  const pass = startPass(session, model);
  const { run: checks, notTested } = selectChecks(rules, new Set([...needsMet(observation), ...pass.needs]));
  const { judgment, notTested: unanswered } = pass.settle(judge({ runId, observations: [observation], checks, rules, severity, ...pass.input }), rules);
  const { findings, coverage, results } = judgment;
  notTested.push(...unanswered, ...unfollowedLinks(observation, checks, results, rules));
  return session.record(buildResult({ ...call, findings, coverage, notTested, environment }), environment);
}
