// The reference planner (milestone 3 plan, decision 1). It stands in for discovery until
// milestone 5: from the initial view's snapshot alone, it writes a Plan that carries out the same
// generic scenarios the milestone 2 harness ran. It is test code, it knows nothing about which page
// it plans for (milestone 2 condition 1), and it decides only where and when to act. Every
// expectation it writes names a versioned rule; judgment alone applies them.

import { resolveTarget, targetRefFor } from "@vedilo/capture";
import { dialogOpeners, fieldsIn, primaryContainer, submitControl } from "@vedilo/discovery";
import { roleExposedCandidates } from "@vedilo/judgment";
import type { RuleRegistry } from "@vedilo/kb";
import { planHash, type A11ySnapshot, type Expectation, type Plan, type PlanApproval, type PlanFlow, type PlanStep, type Scenario } from "@vedilo/shared";

/**
 * Which rules each scenario exercises: a stand-in for the pattern knowledge discovery will read
 * from kb/patterns in milestone 5. It lists rules, never what passes or fails under them.
 */
const SCENARIO_RULES: Record<Scenario, string[]> = {
  "initial-state": [
    "rule.forms.label-present",
    "rule.controls.accessible-name",
    "rule.controls.role-exposed",
    "rule.reading.meaningful-sequence",
    "rule.forms.instructions-reachable",
    "rule.forms.input-purpose",
    "rule.labels.descriptive",
    "rule.hover.content-on-hover",
    "rule.tables.structure",
    "rule.flash.three-flashes",
    "rule.media.alternative-present",
    "rule.media.captions-present",
    "rule.media.description-or-alternative",
    "rule.media.audio-description",
    "rule.media.live-captions",
    "rule.media.speech-text",
    "rule.timing.meta-refresh",
    "rule.timing.page-timer",
    "rule.forms.error-prevention",
    "rule.layout.reflow",
    "rule.layout.orientation",
    "rule.text.resize",
    "rule.text.spacing",
    "rule.page.title",
    "rule.page.language",
    "rule.media.audio-control",
    "rule.page.bypass-blocks",
    "rule.controls.label-in-name",
    "rule.contrast.text-minimum",
    "rule.contrast.non-text",
    "rule.targets.minimum-size",
  ],
  "keyboard-traversal": ["rule.keyboard.operable", "rule.focus.order", "rule.focus.visible", "rule.focus.not-obscured", "rule.keyboard.widget-keys", "rule.controls.state-exposed", "rule.context.on-focus"],
  "fill-form": ["rule.keyboard.operable", "rule.auth.paste-allowed", "rule.context.on-input"],
  "empty-submit": ["rule.forms.error-described-in-text", "rule.forms.error-associated", "rule.forms.error-suggestion", "rule.status.message-announced", "rule.focus.order"],
  "invalid-submit": ["rule.forms.error-described-in-text", "rule.forms.error-associated", "rule.forms.error-suggestion", "rule.status.message-announced", "rule.focus.order"],
  "valid-submit": ["rule.status.message-announced", "rule.focus.order", "rule.keyboard.operable"],
  "open-dialog": ["rule.keyboard.no-trap", "rule.focus.order", "rule.focus.dialog"],
  "next-step": ["rule.forms.redundant-entry", "rule.focus.order"],
};

/** Settle budgets, the same as the milestone 2 harness's defaults. */
const SETTLE_MS = 1500;
const RETRY_MS = 4000;

export interface PlannerOptions {
  planId: string;
  url: string;
  createdAt: string;
  rules: RuleRegistry;
  maxPointerCandidates?: number;
  maxDialogOpeners?: number;
}

export function planFor(snapshot: A11ySnapshot, options: PlannerOptions): Plan {
  const { rules, maxPointerCandidates = 10, maxDialogOpeners = 12 } = options;
  const expectFor = (scenario: Scenario): Expectation[] =>
    SCENARIO_RULES[scenario].flatMap((id) => {
      const rule = rules.latest(id);
      if (!rule) return [];
      return rule.wcag.map((wcag) => ({ rule: { id, version: rule.version }, wcag, source: `reference-planner.${scenario}` }));
    });
  const step = (id: string, scenario: Scenario, fields: Omit<PlanStep, "id" | "pre" | "post" | "settleBudgetMs" | "retryBudgetMs" | "expect"> & Partial<PlanStep>): PlanStep => ({
    id,
    pre: [],
    post: [],
    settleBudgetMs: SETTLE_MS,
    retryBudgetMs: RETRY_MS,
    expect: expectFor(scenario),
    ...fields,
  });
  const flow = (id: string, scenario: Scenario, goal: string, steps: PlanStep[], extra: Partial<PlanFlow> = {}): PlanFlow => ({
    id,
    scenario,
    goal,
    dependsOn: [],
    allowedSensitiveActions: [],
    stop: { kind: "all-steps" },
    steps,
    ...extra,
  });

  const flows: PlanFlow[] = [];
  const container = primaryContainer(snapshot);
  const hasFields = fieldsIn(snapshot, container).length > 0;
  const submitKey = submitControl(snapshot, container);

  // 1. initial-state: the view as loaded, then the pointer and Tab onto its elements for content that
  //    appears on hover or focus (1.4.13), then the view recorded for flashes (2.3.1), then the view's
  //    facts read, whose media and meta refresh facts 1.2.1 to 1.2.5 and 2.2.1 are judged from, and
  //    its title, language, media state, in-page links and control labels 2.4.2, 3.1.1, 1.4.2, 2.4.1
  //    and 2.5.3, and its colours and control boxes 1.4.3, 1.4.11 and 2.5.8, then
  //    the page loaded again with a fake clock whose timers are moved forward (2.2.1), then the page
  //    put at 320 px wide (1.4.10) and in the other orientation (1.3.4), then at 200% zoom (1.4.4)
  //    and with the 1.4.12 text spacing (1.4.12), each compared with its own layout and put back.
  //    The media get a flow of their own on a fresh page, with the flow's own wall budget (decision
  //    286-speech-flow-budget): each audio and video element played by keyboard and its speech
  //    transcribed, and each video's frames sampled over that speech (1.2.1 to 1.2.5). Then each
  //    element presented as a control without a control's role, activated with the pointer on a
  //    fresh page.
  flows.push(
    flow("initial-state", "initial-state", "Read the view as loaded", [
      step("s1", "initial-state", { intent: "Read the view and its reading order", action: { type: "probe", probe: "browse-walk" }, risk: "read" }),
      step("s2", "initial-state", { intent: "Hover and Tab onto elements, and test content that appears", action: { type: "probe", probe: "hover-content" }, risk: "read" }),
      step("s3", "initial-state", { intent: "Record the view for flashes", action: { type: "probe", probe: "flash-record" }, risk: "read" }),
      step("s4", "initial-state", { intent: "Read the view's facts: its title, language, media, links, colours and controls", action: { type: "probe", probe: "view-facts" }, risk: "read" }),
      step("s5", "initial-state", { intent: "Load the page again with a fake clock and move its own timers forward", action: { type: "probe", probe: "clock-advance" }, risk: "read" }),
      step("s6", "initial-state", { intent: "Put the page at 320 pixels wide and compare it with its own layout", action: { type: "probe", probe: "reflow" }, risk: "read" }),
      step("s7", "initial-state", { intent: "Put the page in the other orientation and compare it with its own", action: { type: "probe", probe: "orientation" }, risk: "read" }),
      step("s8", "initial-state", { intent: "Put the page at 200% zoom and compare its text with its own layout", action: { type: "probe", probe: "text-resize" }, risk: "read" }),
      step("s9", "initial-state", { intent: "Apply the 1.4.12 text spacing and compare the page's text with its own layout", action: { type: "probe", probe: "text-spacing" }, risk: "read" }),
    ]),
    flow("initial-state-media", "initial-state", "Play the view's media and read its speech", [
      step("s1", "initial-state", { intent: "Play each audio and video element by keyboard and transcribe its speech", action: { type: "probe", probe: "speech-check" }, risk: "read" }),
      step("s2", "initial-state", { intent: "Sample still frames of each video over its speech", action: { type: "probe", probe: "media-frames" }, risk: "read" }),
    ]),
  );
  roleExposedCandidates(snapshot)
    .map((node) => targetRefFor(snapshot, node.key))
    .filter((target) => resolveTarget(snapshot, target).ok)
    .slice(0, maxPointerCandidates)
    .forEach((target, index) => {
      flows.push(
        flow(`initial-state-pointer-${index + 1}`, "initial-state", "Activate an element presented as a control with the pointer", [
          step("s1", "initial-state", {
            intent: "Activate the element with the pointer and record what changes",
            target,
            action: { type: "probe", probe: "pointer-activation" },
            risk: "submit",
            pre: [{ kind: "target-resolves", target }],
          }),
        ]),
      );
    });

  // 2. keyboard-traversal: the tab sequence, focus styles, obscured focus and a change of context
  //    when focus lands on a stop (3.2.1), then the keys of each tab list, listbox, combobox and menu
  //    button (the probe finds them itself, decision 0059).
  flows.push(
    flow("keyboard-traversal", "keyboard-traversal", "Move through the view with Tab and Shift+Tab", [
      step("s1", "keyboard-traversal", { intent: "Tab through every focusable element until focus cycles", action: { type: "probe", probe: "tab-sequence" }, risk: "read" }),
      step("s2", "keyboard-traversal", { intent: "Reach each widget with Tab and press only navigation keys in it", action: { type: "probe", probe: "widget-keys" }, risk: "read" }),
    ]),
  );

  if (hasFields) {
    // 3. fill-form: every field reached with Tab and given a value by purpose; paste is probed on
    //    password and one-time-code fields first. Then each select, radio group and checkbox is changed
    //    with one key and put back, watching for a change of context (3.2.2). Last, because a change
    //    that loads a new document ends the flow.
    flows.push(
      flow("fill-form", "fill-form", "Fill every field by keyboard", [
        step("s1", "fill-form", { intent: "Fill the form by keyboard, probing paste on secret fields", action: { type: "fill-view", variant: "valid", pasteProbe: true }, risk: "type" }),
        step("s2", "fill-form", { intent: "Change each select, radio group and checkbox by keyboard and put it back", action: { type: "probe", probe: "input-change" }, risk: "submit" }),
      ]),
    );
  }

  if (submitKey || hasFields) {
    // 4. Submits, planned whenever the view has fields or a submit control. With fields and no
    //    control, the executor reports target_not_found: the form can't be submitted. A valid
    //    submit that replaces the fields moves to the next step of the form, which is filled and
    //    submitted in turn until the form stops asking.
    const submit = (id: string, scenario: Scenario, intent: string) => step(id, scenario, { intent, action: { type: "submit-view" }, risk: "submit", pointerFallback: true });
    flows.push(flow("empty-submit", "empty-submit", "Submit the form with every field empty", [submit("s1", "empty-submit", "Submit the form with every field empty")]));
    if (hasFields) {
      flows.push(
        flow("invalid-submit", "invalid-submit", "Submit the form with malformed values", [
          step("s1", "invalid-submit", { intent: "Fill the form with malformed values", action: { type: "fill-view", variant: "invalid" }, risk: "type" }),
          submit("s2", "invalid-submit", "Submit the form with malformed values"),
        ]),
      );
    }
    flows.push(
      flow(
        "valid-submit",
        "valid-submit",
        "Complete the form with valid values",
        [
          ...(hasFields ? [step("s1", "valid-submit", { intent: "Fill the form with valid values", action: { type: "fill-view", variant: "valid" }, risk: "type" })] : []),
          submit(hasFields ? "s2" : "s1", "valid-submit", "Submit the form with valid values"),
        ],
        {
          onNewView: [
            step("n1", "next-step", { intent: "Fill the next step's fields with valid values", action: { type: "fill-view", variant: "valid" }, risk: "type" }),
            submit("n2", "next-step", "Submit the next step"),
          ],
        },
      ),
    );
  }

  // 5. open-dialog: each other button that resolves uniquely is activated by keyboard on a fresh
  //    page; when it opens a dialog, the trap probe runs inside it. Then each one again, on a fresh
  //    page of its own, with the dialog-focus probe: does focus move into the dialog, and back to the
  //    button on Escape? A flow of its own, because the trap probe can leave the dialog open, and a
  //    dialog that is already open can't be opened again (decision #161).
  const openers = dialogOpeners(snapshot, submitKey)
    .filter((target) => resolveTarget(snapshot, target).ok)
    .slice(0, maxDialogOpeners);
  openers.forEach((target, index) => {
    flows.push(
      flow(`open-dialog-${index + 1}`, "open-dialog", "Open a dialog and try to leave it by keyboard", [
        step("s1", "open-dialog", {
          intent: "Activate the button by keyboard and, if a dialog opens, try to leave it",
          target,
          action: { type: "probe", probe: "trap" },
          risk: "submit",
          pre: [{ kind: "target-resolves", target }],
        }),
      ]),
    );
  });
  openers.forEach((target, index) => {
    flows.push(
      flow(`dialog-focus-${index + 1}`, "open-dialog", "Open a dialog by keyboard and close it with Escape", [
        step("s1", "open-dialog", {
          intent: "Open the dialog by keyboard and check where focus goes, then close it with Escape",
          target,
          action: { type: "probe", probe: "dialog-focus" },
          risk: "submit",
          pre: [{ kind: "target-resolves", target }],
        }),
      ]),
    );
  });

  return {
    format: "ally-ai.plan/v1",
    planId: options.planId,
    target: { url: options.url, classification: "form", confidence: 1 },
    source: "reference-planner",
    createdAt: options.createdAt,
    flows,
  };
}

/**
 * The approval a benchmark run records for a plan: kind "fixture", bound to the plan's hash, with
 * the fingerprint of every plan target as it resolves on the initial view. The executor compares
 * the fingerprint with the live view before acting, so a changed view voids the approval.
 */
export function fixtureApproval(plan: Plan, snapshot: A11ySnapshot, approvedAt: string): PlanApproval {
  const fingerprint: PlanApproval["fingerprint"] = [];
  const seen = new Set<string>();
  for (const flow of plan.flows) {
    for (const step of flow.steps) {
      if (!step.target) continue;
      const id = JSON.stringify(step.target);
      if (seen.has(id)) continue;
      seen.add(id);
      const resolution = resolveTarget(snapshot, step.target);
      if (resolution.ok) fingerprint.push({ target: step.target, key: resolution.key });
    }
  }
  return { planHash: planHash(plan), kind: "fixture", approvedBy: "benchmark", approvedAt, fingerprint };
}
