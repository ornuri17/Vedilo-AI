// Runs the generic scenarios on one page and returns its observations, flows and test failures.
// Every page gets the same scenarios in the same order; targets come from discovery on the
// snapshot. Nothing here knows which page it runs on or what is expected of it (milestone 2
// condition 1). Each scenario starts from a freshly loaded page in a fresh browser context.

import type { Page } from "playwright";
import {
  captureTree,
  observeActivation,
  observeDialog,
  observeFill,
  observePointer,
  observeTraversal,
  observeView,
  resolveTarget,
  targetRefFor,
  type CapturedTree,
  type EvidenceStore,
  type ObserveContext,
} from "@ally-ai/capture";
import { roleExposedCandidates } from "@ally-ai/judgment";
import type { A11ySnapshot, Environment, Observation, TargetRef, TestFailure } from "@ally-ai/shared";
import type { Flow } from "@ally-ai/benchmark";
import { dialogOpeners, fieldsIn, implicitSubmitField, primaryContainer, replacedFields, submitControl } from "./discover.ts";
import { isAuthField, valueFor } from "./values.ts";

export interface PageSession {
  page: Page;
  close(): Promise<void>;
}

export interface PageRunOptions {
  runId: string;
  /** Opens the page under test, freshly loaded, in a new browser context. */
  open(): Promise<PageSession>;
  evidence: EvidenceStore;
  environment: Environment;
  /** Upper bounds, so a page with many controls can't run away with the budget. */
  maxPointerCandidates?: number;
  maxDialogOpeners?: number;
  maxSteps?: number;
}

export interface PageRun {
  flows: Flow[];
  observations: Observation[];
  testFailures: TestFailure[];
}

type Scenario = Flow["scenario"];
type SubmitScenario = "empty-submit" | "invalid-submit" | "valid-submit";

export async function runPage(options: PageRunOptions): Promise<PageRun> {
  const { runId, evidence, environment, maxPointerCandidates = 10, maxDialogOpeners = 12, maxSteps = 4 } = options;
  const flows: Flow[] = [];
  const observations: Observation[] = [];
  const testFailures: TestFailure[] = [];
  const contexts = new Map<Scenario, ObserveContext>();

  const contextFor = (scenario: Scenario): ObserveContext => {
    let context = contexts.get(scenario);
    if (!context) {
      context = { runId, flowId: scenario, scenario, evidence, environment, steps: 0 };
      contexts.set(scenario, context);
    }
    return context;
  };
  const finish = (scenario: Scenario, status: Flow["status"]) => {
    const existing = flows.find((flow) => flow.flowId === scenario);
    if (existing) existing.status = status;
    else flows.push({ flowId: scenario, scenario, status });
  };
  const fail = async (context: ObserveContext, reason: TestFailure["reason"], detail: string, snapshot?: A11ySnapshot) => {
    context.steps += 1;
    const stepId = `s${context.steps}`;
    const refs = snapshot ? [await context.evidence.putSnapshot(`${context.flowId}-${stepId}-blocked.json`, snapshot)] : [];
    testFailures.push({ runId, flowId: context.flowId, stepId, reason, detail, evidence: refs });
    finish(context.scenario as Scenario, "test_failure");
  };
  const withPage = async (scenario: Scenario, body: (page: Page, context: ObserveContext) => Promise<void>) => {
    const session = await options.open();
    try {
      await body(session.page, contextFor(scenario));
    } catch (error) {
      await fail(contextFor(scenario), "environment_error", `the ${scenario} scenario stopped: ${(error as Error).message.split("\n")[0]}`);
    } finally {
      await session.close();
    }
  };
  /** Resolves a target on a freshly captured tree; undefined when it isn't exactly one element. */
  const resolveOn = (tree: CapturedTree, target: TargetRef) => {
    const resolution = resolveTarget(tree.snapshot, target);
    return resolution.ok ? resolution.key : undefined;
  };
  const fill = (page: Page, context: ObserveContext, tree: CapturedTree, kind: "valid" | "invalid", pasteProbes = false) => {
    const fields = fieldsIn(tree.snapshot, primaryContainer(tree.snapshot));
    const entries = fields.map((key) => ({ key, value: valueFor(tree.snapshot.nodes[key]!, kind) }));
    const pasteInto = pasteProbes ? fields.filter((key) => isAuthField(tree.snapshot.nodes[key]!)) : [];
    return observeFill(page, context, entries, { pasteInto });
  };

  // 1. initial-state: the view as loaded, then each element presented as a control without a
  //    control's role is activated with the pointer, each on a fresh page.
  let initial: A11ySnapshot | undefined;
  await withPage("initial-state", async (page, context) => {
    const view = await observeView(page, context);
    observations.push(view.observation);
    initial = view.observation.browser.after;
    finish("initial-state", "completed");
  });
  if (initial) {
    const snapshot = initial;
    const candidates = roleExposedCandidates(snapshot).slice(0, maxPointerCandidates).map((node) => targetRefFor(snapshot, node.key));
    for (const target of candidates) {
      await withPage("initial-state", async (page, context) => {
        const tree = await captureTree(page);
        const key = resolveOn(tree, target);
        if (key) observations.push((await observePointer(page, context, key, tree)).observation);
      });
    }
  }

  // 2. keyboard-traversal: the tab sequence, focus styles and obscured focus.
  await withPage("keyboard-traversal", async (page, context) => {
    observations.push((await observeTraversal(page, context)).observation);
    finish("keyboard-traversal", "completed");
  });

  // 3. fill-form: every field reached with Tab and given a value by purpose; paste is probed on
  //    password and one-time-code fields first.
  await withPage("fill-form", async (page, context) => {
    const tree = await captureTree(page);
    if (fieldsIn(tree.snapshot, primaryContainer(tree.snapshot)).length === 0) return;
    observations.push((await fill(page, context, tree, "valid", true)).observation);
    finish("fill-form", "completed");
  });

  // 4. Submits: empty, with malformed values, and with valid values. A valid submit that replaces
  //    the fields with new ones is recorded as next-step, and the next view is filled and submitted.
  for (const scenario of ["empty-submit", "invalid-submit", "valid-submit"] as SubmitScenario[]) {
    await withPage(scenario, async (page, context) => {
      let tree = await captureTree(page);
      if (scenario !== "empty-submit") tree = (await fill(page, context, tree, scenario === "valid-submit" ? "valid" : "invalid")).tree;
      for (let step = 0; step < maxSteps; step++) {
        const container = primaryContainer(tree.snapshot);
        const submitKey = submitControl(tree.snapshot, container);
        if (!submitKey) {
          await fail(context, "target_not_found", "no control that submits the form was found", tree.snapshot);
          return;
        }
        const target = targetRefFor(tree.snapshot, submitKey);
        const resolution = resolveTarget(tree.snapshot, target);
        const label = `${target.role} "${target.name || target.text || ""}"`;
        if (!resolution.ok) {
          if (resolution.reason === "target_disabled") {
            // Parked, not failed: the step can't run until something else enables it.
            finish(scenario, "parked");
            return;
          }
          await fail(context, resolution.reason, `the submit control ${label} resolves to ${resolution.matches.length} elements`, tree.snapshot);
          return;
        }
        const implicitFrom = implicitSubmitField(tree.snapshot, container);
        const options = implicitFrom ? { tree, implicitFrom, intent: `submit the form (${scenario})` } : { tree, intent: `submit the form (${scenario})` };
        const submitted = await observeActivation(page, context, resolution.key, options);
        if (scenario === "valid-submit" && replacedFields(tree.snapshot, submitted.tree.snapshot)) {
          submitted.observation.context.scenario = "next-step";
          submitted.observation.context.flowId = "next-step";
          observations.push(submitted.observation);
          finish("next-step", "completed");
          tree = (await fill(page, context, submitted.tree, "valid")).tree;
          continue;
        }
        observations.push(submitted.observation);
        finish(scenario, "completed");
        return;
      }
      await fail(context, "budget_exceeded", `the form still asked for more after ${maxSteps} steps`, tree.snapshot);
    });
  }

  // 5. open-dialog: each other button that resolves uniquely is activated by keyboard on a fresh
  //    page; when it opens a dialog, the trap probe runs inside it.
  if (initial) {
    const snapshot = initial;
    const openers = dialogOpeners(snapshot, submitControl(snapshot, primaryContainer(snapshot)))
      .filter((target) => resolveTarget(snapshot, target).ok)
      .slice(0, maxDialogOpeners);
    for (const target of openers) {
      await withPage("open-dialog", async (page, context) => {
        const tree = await captureTree(page);
        const key = resolveOn(tree, target);
        const opened = key ? await observeDialog(page, context, key, tree) : null;
        if (!opened) return;
        observations.push(opened.observation);
        finish("open-dialog", "completed");
      });
    }
  }

  return { flows, observations, testFailures };
}
