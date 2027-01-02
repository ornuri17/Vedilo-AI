// The constrained executor (milestone 3 plan, section 2; architecture brief, "Execution"). It runs
// an approved, validated plan flow by flow, each in a fresh browser context, under guards, and
// writes a trace per step. It returns observations, test failures and traces. It judges nothing:
// judgment turns the observations into findings, under the versioned rules alone.
//
// All input reaches the page through capture's observation builders, which use page.keyboard and
// page.mouse only. This module never sends input of its own (a static test enforces it).

import type { Page } from "playwright";
import {
  captureTree,
  CLOCK_OTHER_PAGE,
  focusByKeyboard,
  captureStep,
  observeClock,
  observeActivation,
  observeCharacterKeys,
  observeDeviceMotion,
  observeDialog,
  observeDialogFocus,
  observeFill,
  observeFlashes,
  observeHover,
  observeInputChange,
  observeMotion,
  observeOrientation,
  observePointer,
  observePointerCancel,
  observeReflow,
  observeMediaFrames,
  observeSpeech,
  observeTextResize,
  observeTextSpacing,
  observeTraversal,
  observeView,
  observeViewFacts,
  observeWidgetKeys,
  pageResources,
  playerHolding,
  resolveTarget,
  targetRefFor,
  type CapturedTree,
  type EvidenceStore,
  type Observed,
  type ObserveContext,
} from "@vedilo/capture";
import { fieldsIn, generatedValue, implicitSubmitField, isAuthField, primaryContainer, replacedFields, submitControl, valueFor } from "@vedilo/discovery";
import type { Guards } from "@vedilo/kb";
import {
  activatesTarget,
  approvalMatches,
  type A11ySnapshot,
  type Environment,
  type Observation,
  type PlanApproval,
  type PlanFlow,
  type PlanStep,
  type Scenario,
  type SpeechElement,
  type TargetRef,
  type TestFailure,
  type TraceStep,
  type ValidPlan,
} from "@vedilo/shared";
import { evaluate, noFields } from "./conditions.ts";
import { consequenceTags, tagConsequences } from "./consequence.ts";
import { authWall, budget, LoopGuard, originOf, riskFor, settleBudgets, stateFingerprint, type Stop } from "./guards.ts";

export interface PageSession {
  page: Page;
  close(): Promise<void>;
}

export interface ExecutorDeps {
  runId: string;
  /** Opens the page under test, freshly loaded, in a new browser context. */
  open(): Promise<PageSession>;
  evidence: EvidenceStore;
  environment: Environment;
  guards: Guards;
  /** Tests on inline pages only: accept a fixture approval for a page off the loopback fixture server. */
  allowFixtureApprovals?: boolean;
}

export interface ExecutedFlow {
  flowId: string;
  scenario: Scenario;
  status: "completed" | "test_failure" | "parked";
}

export interface PlanRun {
  flows: ExecutedFlow[];
  observations: Observation[];
  testFailures: TestFailure[];
  traces: TraceStep[];
}

/** Steps that send an activation to the page, after which the view's state is fingerprinted. */
const ACTIVATES = (step: PlanStep) =>
  step.action.type === "submit-view" || step.action.type === "keyboard" || step.action.type === "pointer" ||
  (step.action.type === "probe" && activatesTarget(step.action.probe));

/** Runs every flow of an approved plan. Refuses a plan whose approval doesn't bind to it. */
export async function runPlan(plan: ValidPlan, approval: PlanApproval, deps: ExecutorDeps): Promise<PlanRun> {
  const bound = approvalMatches(plan, approval);
  if (!bound.ok) throw new Error(`refusing to run plan ${plan.planId}: ${bound.reason}`);
  if (approval.kind === "fixture" && !deps.allowFixtureApprovals && !isLoopback(plan.target.url)) {
    throw new Error(`refusing to run plan ${plan.planId}: a fixture approval only covers pages on the fixture server`);
  }
  const run: PlanRun = { flows: [], observations: [], testFailures: [], traces: [] };
  const planOrigin = originOf(plan.target.url);

  // Material change since approval: every fingerprinted target must still resolve to the same key,
  // but for a control of a native media player, which is compared as its media element.
  const changed = await materialChange(approval, deps);
  if (changed) {
    const refs = changed.snapshot ? [await deps.evidence.putSnapshot("plan-s0-site-changed.json", changed.snapshot)] : [];
    for (const flow of plan.flows) {
      run.testFailures.push({ runId: deps.runId, flowId: flow.id, stepId: "s0", reason: "site_changed", detail: `the approval is void: ${changed.reason}`, evidence: refs });
      run.flows.push({ flowId: flow.id, scenario: flow.scenario, status: "test_failure" });
    }
    return run;
  }

  const ended = new Map<string, ExecutedFlow["status"]>();
  // The view states already tagged for consequences in this run, so each is tagged (and asked about) once.
  const taggedViews = new Set<string>();
  for (const flow of plan.flows) {
    const blockedBy = flow.dependsOn.find((id) => ended.get(id) !== "completed");
    if (blockedBy) {
      // Parked together with the flow it depends on (architecture brief, "Parking and resume").
      run.flows.push({ flowId: flow.id, scenario: flow.scenario, status: "parked" });
      ended.set(flow.id, "parked");
      continue;
    }
    const status = await runFlow(plan, flow, planOrigin, deps, run, taggedViews);
    ended.set(flow.id, status);
  }
  return run;
}

function isLoopback(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

async function materialChange(approval: PlanApproval, deps: ExecutorDeps): Promise<{ reason: string; snapshot?: A11ySnapshot } | undefined> {
  if (approval.fingerprint.length === 0) return undefined;
  const session = await deps.open();
  try {
    const { snapshot } = await captureTree(session.page);
    for (const entry of approval.fingerprint) {
      const resolution = resolveTarget(snapshot, entry.target);
      if (resolution.ok && resolution.key === entry.key) continue;
      // The browser builds a player's controls a moment after load and renames them as it plays, so
      // one that is missing or renamed now is no change while its media element is still there.
      if (playerHolding(snapshot, entry.target, entry.key)) continue;
      const label = `${entry.target.role} "${entry.target.name || entry.target.text || ""}"`;
      if (!resolution.ok) return { reason: `${label} no longer resolves (${resolution.reason})`, snapshot };
      if (resolution.key !== entry.key) return { reason: `${label} resolves to a different element than at approval`, snapshot };
    }
    return undefined;
  } finally {
    await session.close();
  }
}

interface StepResult {
  stop?: Stop & { park?: boolean };
  /** The step replaced the view's fields with new ones (the next step of a multi-step form). */
  newView?: boolean;
}

async function runFlow(plan: ValidPlan, flow: PlanFlow, planOrigin: string, deps: ExecutorDeps, run: PlanRun, taggedViews: Set<string>): Promise<ExecutedFlow["status"]> {
  const { runId, evidence, environment, guards } = deps;
  const context: ObserveContext = { runId, flowId: flow.id, scenario: flow.scenario, evidence, environment, steps: 0 };
  // A follow-up flow (the next step of a multi-step form) has its own id under this flow's,
  // and ends with this flow: it isn't complete while the flow it belongs to failed or parked.
  const followUps = new Set<string>();
  const record = (flowId: string, scenario: Scenario, status: ExecutedFlow["status"]) => {
    const existing = run.flows.find((entry) => entry.flowId === flowId);
    if (existing) existing.status = status;
    else run.flows.push({ flowId, scenario, status });
    if (flowId === flow.id) for (const id of followUps) record(id, "next-step", status);
  };
  const session = await deps.open();
  const startedAt = Date.now();
  // The time steps spent outside the browser on programs with caps of their own (the transcriber):
  // the wall budget doesn't count it (decision 286-speech-flow-budget).
  let offlineMs = 0;
  const loop = new LoopGuard(guards);
  let llmCalls = 0;
  let executed = 0;
  // Kept outside the loop, so a stop on the error path still leaves a trace and the last view.
  let lastTree: CapturedTree | undefined;
  let currentTrace: TraceStep | undefined;
  try {
    let tree = await captureTree(session.page);
    lastTree = tree;
    loop.record(stateFingerprint(session.page.url(), tree.snapshot));
    const pending: PlanStep[] = [...flow.steps];
    let previousPostFailed = false;
    while (pending.length > 0) {
      const step = pending.shift()!;
      const stepStarted = Date.now();
      const trace: TraceStep = {
        runId, planId: plan.planId, flowId: flow.id, stepId: "", planStepId: step.id, intent: step.intent,
        action: step.action, risk: { declared: step.risk, effective: step.risk, allowed: [] }, guards: [], pre: [], post: [],
        evidence: [], deviation: null, outcome: "ran", timings: { startedAt: new Date(stepStarted).toISOString(), elapsedMs: 0 }, reasoning: [], llmCalls,
      };
      if (step.target) trace.target = step.target;
      currentTrace = trace;
      lastTree = tree;
      const finishTrace = async (observation?: Observation) => {
        trace.stepId = observation?.context.stepId ?? `s${context.steps}`;
        trace.timings.elapsedMs = Date.now() - stepStarted;
        trace.llmCalls = llmCalls;
        const ref = await evidence.putJson("trace_step", `${flow.id}-${trace.stepId}-${step.id}-trace.json`, trace);
        if (observation) observation.browser.evidence.push(ref);
        run.traces.push(trace);
        return ref;
      };
      const fail = async (stop: Stop, park = false) => {
        context.steps += 1;
        const stepId = `s${context.steps}`;
        trace.outcome = "stopped";
        trace.deviation = { tier: 2, reason: stop.detail };
        const refs = [await evidence.putSnapshot(`${flow.id}-${stepId}-blocked.json`, tree.snapshot)];
        refs.push(await finishTrace());
        if (park) {
          record(flow.id, flow.scenario, "parked");
          return "parked" as const;
        }
        run.testFailures.push({ runId, flowId: flow.id, stepId, reason: stop.reason, detail: stop.detail, evidence: refs });
        record(flow.id, flow.scenario, "test_failure");
        return "test_failure" as const;
      };

      // 1. Budgets.
      const budgetCheck = budget(guards, { steps: executed, startedAt: startedAt + offlineMs, llmCalls });
      trace.guards.push(budgetCheck.decision);
      if (budgetCheck.stop) return await fail(budgetCheck.stop);

      // 2. Preconditions.
      trace.pre = evaluate(step.pre, { view: tree.snapshot, url: session.page.url(), planOrigin });
      if (trace.pre.some((entry) => !entry.held)) {
        if (previousPostFailed) {
          // The previous step didn't reach its expected state, so the product likely stopped the
          // flow. The flow is complete; judgment decides from the observations whether that is a finding.
          trace.outcome = "skipped";
          trace.reasoning.push("a precondition failed after the previous step's postcondition failed; the flow ends here");
          await finishTrace();
          break;
        }
        return await fail({ reason: "site_changed", detail: `a precondition of step ${step.id} doesn't hold on the live view` });
      }

      // 3. Auth walls, before any step that types or submits, judged on the stricter of the
      //    declared risk and the risk the action carries. Steps that only read still run.
      const actionRisk = riskFor(guards, flow, step.risk, step.action).risk.effective;
      if (actionRisk !== "read") {
        const resources = await pageResources(session.page, guards.authWalls.captcha.containerClasses);
        const wall = authWall(guards, tree.snapshot, resources, planOrigin);
        trace.guards.push(wall.decision);
        if (wall.stop) return await fail(wall.stop);
      }

      // 4. Resolve the target: the plan's, or the live view's for view-level steps.
      const resolved = resolveStep(step, tree);
      trace.resolution = resolved.trace;
      if (resolved.viewTargets) trace.viewTargets = resolved.viewTargets;
      trace.reasoning.push(resolved.reasoning);
      if (resolved.stop) return await fail(resolved.stop, resolved.stop.park);
      const node = resolved.key ? tree.snapshot.nodes[resolved.key] : undefined;

      // 5. Risk: declared, and inferred from the control being activated. The stricter one wins.
      const riskCheck = riskFor(guards, flow, step.risk, step.action, ACTIVATES(step) && node ? { role: node.role, name: node.name || node.text || "" } : undefined);
      trace.risk = riskCheck.risk;
      trace.guards.push(riskCheck.decision);
      if (riskCheck.stop) return await fail(riskCheck.stop);

      // 6. Act, settle and observe, through capture's trusted-input builders.
      const before = tree;
      const observed = await act(session.page, context, flow, step, resolved, tree, guards, deps.open, run.observations);
      executed += 1;
      if (!observed) {
        trace.outcome = "skipped";
        const why = step.action.type === "probe" && step.action.probe === "clock-advance" ? CLOCK_OTHER_PAGE : "no dialog opened";
        trace.reasoning.push(`the step produced nothing to observe (${why})`);
        await finishTrace();
        continue;
      }
      if (observed.offlineMs) {
        offlineMs += observed.offlineMs;
        // In seconds: the scrubber takes a run of six digits for a one-time code.
        trace.reasoning.push(`${(observed.offlineMs / 1000).toFixed(1)} s of the step waited for or ran the transcriber, which the flow's wall budget doesn't count`);
      }
      tree = observed.tree;
      lastTree = tree;
      const observation = observed.observation;
      trace.focus = focusOf(observation);
      if (observation.browser.settle) trace.settle = observation.browser.settle;
      trace.evidence = [...observation.browser.evidence];

      // 7. Postconditions, and whether the step moved the flow to a new view of fields.
      trace.post = evaluate(step.post, { before: before.snapshot, view: tree.snapshot, url: session.page.url(), planOrigin });
      previousPostFailed = trace.post.some((entry) => !entry.held);
      let newView = false;
      if (step.action.type === "submit-view" && flow.onNewView && replacedFields(before.snapshot, tree.snapshot)) {
        // The submit led to the next step of the form: it is recorded under the next-step scenario.
        newView = true;
        observation.context.scenario = "next-step";
        const followUp = `${flow.id}/next-step`;
        observation.context.flowId = followUp;
        followUps.add(followUp);
        record(followUp, "next-step", "completed");
        trace.reasoning.push("the submit replaced the view's fields: recorded as next-step, and the flow's onNewView steps follow");
      }
      // 8. Consequence tags (decision #104): the controls on the step's view that would pay or
      //    delete, and the forms that take card details, once per view state in the run. It only
      //    reads: nothing is pressed or focused, and the risk guard in step 5 is what stops those steps.
      const view = observation.browser.after;
      const viewState = stateFingerprint(view.url, view);
      if (!taggedViews.has(viewState)) {
        taggedViews.add(viewState);
        const consequence = await tagConsequences(session.page, tree, guards.risk, view);
        if (consequence) observation.browser.probes.push(consequence);
      }
      // 9. Loop detection, after every step that activated something. The step's own
      //    observation is kept; the flow stops after it, cited by the same trace.
      if (ACTIVATES(step)) {
        const loopCheck = loop.record(stateFingerprint(session.page.url(), tree.snapshot));
        trace.guards.push(loopCheck.decision);
        if (loopCheck.stop) {
          trace.outcome = "stopped";
          trace.deviation = { tier: 2, reason: loopCheck.stop.detail };
          run.observations.push(observation);
          const ref = await finishTrace(observation);
          run.testFailures.push({ runId, flowId: flow.id, stepId: observation.context.stepId, reason: loopCheck.stop.reason, detail: loopCheck.stop.detail, evidence: [ref] });
          record(flow.id, flow.scenario, "test_failure");
          return "test_failure";
        }
      }
      run.observations.push(observation);
      await finishTrace(observation);

      // 10. Stop condition, then the next view's steps.
      if (flow.stop.kind === "after-step" && flow.stop.step === step.id) break;
      if (flow.stop.kind === "no-fields" && noFields(tree.snapshot)) break;
      if (flow.stop.kind === "dialog-open" && evaluate([{ kind: "dialog-open" }], { view: tree.snapshot, url: session.page.url(), planOrigin })[0]!.held) break;
      if (newView) pending.unshift(...flow.onNewView!);
    }
    record(flow.id, flow.scenario, "completed");
    return "completed";
  } catch (error) {
    context.steps += 1;
    const stepId = `s${context.steps}`;
    const detail = `the ${flow.scenario} flow stopped: ${(error as Error).message.split("\n")[0]}`;
    const refs = [];
    try {
      if (lastTree) refs.push(await evidence.putSnapshot(`${flow.id}-${stepId}-error.json`, lastTree.snapshot));
      if (currentTrace && !run.traces.includes(currentTrace)) {
        Object.assign(currentTrace, { stepId, outcome: "stopped", deviation: { tier: 2, reason: detail } });
        currentTrace.reasoning.push("the environment failed during the step");
        refs.push(await evidence.putJson("trace_step", `${flow.id}-${stepId}-${currentTrace.planStepId}-trace.json`, currentTrace));
        run.traces.push(currentTrace);
      }
    } catch {
      // The evidence store failed too; the test failure is still reported without it.
    }
    run.testFailures.push({ runId, flowId: flow.id, stepId, reason: "environment_error", detail, evidence: refs });
    record(flow.id, flow.scenario, "test_failure");
    return "test_failure";
  } finally {
    await session.close();
  }
}

interface Resolved {
  key?: string;
  /** For fill-view: the fields to fill, in document order. */
  fields?: string[];
  implicitFrom?: string;
  viewTargets?: TargetRef[];
  trace: NonNullable<TraceStep["resolution"]>;
  reasoning: string;
  stop?: Stop & { park?: boolean };
}

function resolveStep(step: PlanStep, tree: CapturedTree): Resolved {
  const { snapshot } = tree;
  const byRef = (target: TargetRef, what: string): Resolved => {
    const resolution = resolveTarget(snapshot, target);
    const label = `${what} ${target.role} "${target.name || target.text || ""}"`;
    if (resolution.ok) {
      const node = snapshot.nodes[resolution.key]!;
      return { key: resolution.key, trace: { key: resolution.key, treePath: node.treePath, matches: 1, outcome: "resolved" }, reasoning: `resolved ${label} by role and name, 1 match` };
    }
    const trace = { matches: resolution.matches.length, outcome: resolution.reason };
    if (resolution.reason === "target_disabled") {
      // Parked, not failed: the step can't run until something else enables the control.
      return { trace, reasoning: `${label} is disabled`, stop: { reason: "target_not_found", detail: `${label} is disabled`, park: true } };
    }
    return { trace, reasoning: `${label} resolves to ${resolution.matches.length} elements`, stop: { reason: resolution.reason, detail: `${label} resolves to ${resolution.matches.length} elements` } };
  };

  switch (step.action.type) {
    case "fill-view": {
      const fields = fieldsIn(snapshot, primaryContainer(snapshot));
      return {
        fields,
        viewTargets: fields.map((key) => targetRefFor(snapshot, key)),
        trace: { matches: fields.length, outcome: "view-level" },
        reasoning: `found ${fields.length} fields on the live view`,
      };
    }
    case "submit-view": {
      const container = primaryContainer(snapshot);
      const submitKey = submitControl(snapshot, container);
      if (!submitKey) {
        return { trace: { matches: 0, outcome: "target_not_found" }, reasoning: "no submit control on the live view", stop: { reason: "target_not_found", detail: "no control that submits the form was found" } };
      }
      const target = targetRefFor(snapshot, submitKey);
      const resolved = byRef(target, "the submit control");
      if (resolved.key) {
        resolved.viewTargets = [target];
        const implicitFrom = implicitSubmitField(snapshot, container);
        if (implicitFrom) resolved.implicitFrom = implicitFrom;
      }
      return resolved;
    }
    default:
      return step.target ? byRef(step.target, "the target") : { trace: { matches: 0, outcome: "view-level" }, reasoning: "the step acts on the whole view" };
  }
}

/** The speech-check results of a flow (and its follow-ups) so far, in run order. */
function speechOfFlow(observations: Observation[], flowId: string): SpeechElement[] {
  return observations
    .filter((observation) => observation.context.flowId === flowId || observation.context.flowId.startsWith(`${flowId}/`))
    .flatMap((observation) => observation.browser.probes.flatMap((probe) => (probe.kind === "speech" ? probe.elements : [])));
}

async function act(page: Page, context: ObserveContext, flow: PlanFlow, step: PlanStep, resolved: Resolved, tree: CapturedTree, guards: Guards, open: ExecutorDeps["open"], earlier: Observation[]): Promise<Observed | null> {
  const settle = settleBudgets(guards, step);
  const action = step.action;
  switch (action.type) {
    case "probe":
      switch (action.probe) {
        case "browse-walk":
          return observeView(page, context);
        case "tab-sequence":
          return observeTraversal(page, context);
        case "pointer-activation":
          return observePointer(page, context, resolved.key!, tree);
        case "trap":
          return observeDialog(page, context, resolved.key!, tree, settle);
        case "paste":
          return observeFill(page, context, [{ key: resolved.key!, value: "" }], { pasteInto: [resolved.key!] });
        case "hover-content":
          // Throws when the page isn't put back afterwards: the flow then ends in environment_error.
          return observeHover(page, context);
        case "widget-keys":
          // Throws when the page isn't put back afterwards, like hover-content.
          return observeWidgetKeys(page, context);
        case "dialog-focus":
          // Null when no dialog opened: the step is then skipped, as for the trap probe.
          return observeDialogFocus(page, context, resolved.key!, tree, settle);
        case "view-facts":
          // Reads only: no input is sent.
          return observeViewFacts(page, context);
        case "flash-record":
          // Records the view for up to 10 s; sends no input and runs nothing in the page.
          return observeFlashes(page, context);
        case "reflow":
          // Puts the page at 320 px and back; sends no input. Throws when it isn't back at its size: environment_error.
          return observeReflow(page, context);
        case "orientation":
          // Puts the page in the other orientation and back, like reflow.
          return observeOrientation(page, context);
        case "text-resize":
          // Puts the page at 200% zoom and back; sends no input. Throws when it isn't back: environment_error.
          return observeTextResize(page, context);
        case "text-spacing":
          // Puts the 1.4.12 text spacing on the page and takes it off, like text-resize.
          return observeTextSpacing(page, context);
        case "input-change":
          // Changes each select, radio group and checkbox by keyboard and puts it back (submit risk: a change may submit).
          // Throws when the page isn't put back, like widget-keys; a change that loads a new document ends the probe.
          return observeInputChange(page, context);
        case "clock-advance":
          // Loads the page again in a context of its own (the run's opener) with a fake clock; the page here is only read.
          // Null when the opener's page isn't this one (the flow moved on): the step is then skipped with that reason.
          return observeClock(page, context, open);
        case "motion-watch":
          // Watches the view for 5.5 s for what moves or updates by itself; sends no input (decision #195, card 5).
          return observeMotion(page, context);
        case "character-keys":
          // Presses character keys with focus on the body, in a page of its own from the run's opener (submit risk). Card 6.
          return observeCharacterKeys(page, context, open);
        case "pointer-cancel":
          // Presses the pointer down on the target, or on the controls inside it, and moves off before release
          // (target-activating, submit risk; decision #196). The controls tagged as paying or deleting are never pressed.
          // Throws when the page isn't put back, like widget-keys.
          return observePointerCancel(page, context, resolved.key!, tree, { skip: consequenceTags(tree.snapshot, guards.risk)?.controls.map((control) => control.key) ?? [] });
        case "device-motion":
          // Sets the browser's emulated device motion and orientation, then clears them (submit risk). Card 8.
          return observeDeviceMotion(page, context);
        case "speech-check":
          // Plays each audio and video element with Space on its own controls or a Play button near it, and transcribes
          // the audio the browser already received; the bytes stay in memory (decision #275). Only starts media: a read.
          return observeSpeech(page, context);
        case "media-frames":
          // Pauses each video element, seeks it to sample times and draws its picture, then puts it back; sends no input
          // (decision #285). The times come from the speech this flow's speech-check steps found. Frames stay in memory.
          return observeMediaFrames(page, context, { speech: speechOfFlow(earlier, flow.id) });
      }
      break;
    case "fill-view": {
      const fields = resolved.fields ?? [];
      const entries = fields.map((key) => ({ key, value: valueFor(tree.snapshot.nodes[key]!, action.variant) }));
      const pasteInto = action.pasteProbe ? fields.filter((key) => isAuthField(tree.snapshot.nodes[key]!)) : [];
      return observeFill(page, context, entries, { pasteInto });
    }
    case "submit-view": {
      const options = { tree, intent: `submit the form (${flow.scenario})`, settle, pointerFallback: step.pointerFallback ?? false };
      return observeActivation(page, context, resolved.key!, resolved.implicitFrom ? { ...options, implicitFrom: resolved.implicitFrom } : options);
    }
    case "type": {
      if (!("generated" in action.value)) throw new Error("secret references need the secrets store (milestone 6)");
      const value = generatedValue(action.value.generated.purpose, action.value.generated.variant);
      return observeFill(page, context, [{ key: resolved.key!, value }]);
    }
    case "pointer":
      return observePointer(page, context, resolved.key!, tree);
    case "keyboard": {
      if (action.keys.length === 1 && action.keys[0] === "Enter") {
        return observeActivation(page, context, resolved.key!, { tree, intent: step.intent, settle, pointerFallback: step.pointerFallback ?? false });
      }
      // Other keys: focus the target by keyboard, confirm it landed, then press the keys in order.
      const attempt = await focusByKeyboard(page, resolved.key!, tree);
      if (!attempt.reached) throw new Error(`the target can't be reached by keyboard, so ${action.keys.join("+")} wasn't sent`);
      const captured = await captureStep(page, async () => {
        for (const key of action.keys) await page.keyboard.press(key);
      }, { ...settle, before: attempt.tree });
      return observeView(page, context, step.intent).then((view) => {
        view.observation.browser.before = captured.before.snapshot;
        view.observation.browser.diff = captured.diff;
        view.observation.browser.settle = captured.settle;
        view.observation.context.action = { type: "keyboard", keys: action.keys };
        return view;
      });
    }
  }
  return null;
}

function focusOf(observation: Observation): TraceStep["focus"] {
  const activation = observation.browser.probes.filter((probe) => probe.kind === "activation").at(-1);
  const reach = observation.browser.probes.filter((probe) => probe.kind === "keyboard-reach").at(-1);
  // The executor never records an external activation: that is a step the team's own test performs (auditStep).
  if (activation?.kind === "activation" && activation.via !== "external") {
    return { method: activation.via, landed: activation.via !== "pointer", ...(reach?.kind === "keyboard-reach" ? { presses: reach.presses } : {}) };
  }
  if (reach?.kind === "keyboard-reach") return { method: "keyboard", presses: reach.presses, landed: reach.reached };
  if (observation.context.action?.type === "pointer") return { method: "pointer", landed: false };
  return { method: "none", landed: false };
}
