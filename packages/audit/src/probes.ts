// The opt-in probes of audit(page). Each one sends trusted input to the team's page, so none runs
// unless `probes` names it, and each runs after the view has been recorded as it was.
// - keyboard: Tab through the page (focus order, focus visible, focus not obscured), then the trap
//   probe on each modal dialog that is already open. The trap probe presses Tab, Shift+Tab and
//   Escape, then Enter and Space on the controls inside: Escape may close the dialog, and Enter or
//   Space may press a control in it.
// - paste: on each empty password or one-time-code field, Ctrl+A and Backspace, then a paste of
//   known text, then Ctrl+A and Backspace again. It overwrites the clipboard. A field with a value is
//   never probed, because the probe would delete the value.
// - hover: the pointer moves onto up to 20 elements and Tab walks up to 20 stops; on content that
//   appears, Escape is pressed and the pointer moves onto the content (capture's hover.ts). Escape
//   may close something else that listens for it. The probe puts the pointer at rest, focus back by
//   Tab and the scroll position back itself, and fails the audit when it can't.
// - widgets: Tab walks the page once, then each tab list, listbox, ARIA combobox and menu button (up
//   to 10) is reached with Tab and only navigation keys are pressed in it: arrows, Home, End and
//   Escape, and Alt+ArrowDown, ArrowDown or Enter on an opener (capture's widgets.ts). It never
//   presses Enter or Space on an item, so no option or menu item is chosen. The arrows can move a
//   tab list's selection: the probe moves it back, closes each popup it opened, and fails the audit
//   when the page isn't back.
// - inputs: each select, radio group and checkbox (up to 20) is reached with Tab and changed with
//   one key (Space, ArrowDown or ArrowUp), then put back with the opposite key (capture's inputs.ts).
//   A change may submit a form or load another page, which is what 3.2.2 looks for: on a page that
//   loads a new document the audit fails, since the view is gone. A control whose value no key can
//   put back (a radio group with nothing checked) is never changed. The probe fails the audit when
//   the page isn't back.
// After each probe, focus is put back with Tab only (never by script) and the scroll position is
// restored. Whether that worked is reported, never assumed.

import type { Page } from "playwright";
import {
  captureTree,
  fieldKeys,
  fieldValueFacts,
  focusedBackendId,
  observeHover,
  observeInputChange,
  observeOpenDialog,
  observePaste,
  observeTraversal,
  observeWidgetKeys,
  openModalDialogs,
  readViewFacts,
  returnFocus,
  scrollTo,
  type CapturedTree,
  type ObserveContext,
} from "@vedilo/capture";
import { pasteApplies, type Check } from "@vedilo/judgment";
import type { RuleRegistry } from "@vedilo/kb";
import { listOf } from "@vedilo/reporting";
import type { Observation, Scenario } from "@vedilo/shared";
import type { Need } from "./needs.ts";
import type { NotTested } from "./result.ts";

/** Probes audit may run on the team's page. Each sends input; none runs unless named. */
export type ViewProbe = "keyboard" | "paste" | "hover" | "widgets" | "inputs";

export const VIEW_PROBES: readonly ViewProbe[] = ["keyboard", "paste", "hover", "widgets", "inputs"];

/** What the probes did to the page, and whether it was put back. */
export interface ProbeReport {
  ran: ViewProbe[];
  /** Focus is back on the element (or the document) that had it before the probes. */
  focusRestored: boolean;
  /** The window's scroll position is back where it was. */
  scrollRestored: boolean;
  /** Every field that was in the view has the value, or checked state, it had before. */
  fieldsRestored: boolean;
}

export const PROBE_REASONS = {
  noOpenDialog: "needs a modal dialog that is open when audit is called: the trap probe runs only there in v1",
  dialogClosed: "a modal dialog that was open when audit was called closed during an earlier probe, before its trap probe could run",
  noPasteField: "no empty password or one-time-code field in the view to paste into",
  fieldHasValue: "a password or one-time-code field has a value, and the paste probe runs only on empty fields because it would delete the value",
  noHoverContent: "no content appeared when the hover probe moved the pointer onto up to 20 elements and Tabbed through up to 20 stops",
  noWidget: "no tab list, listbox, ARIA combobox or menu button in the view for the widget probe to try",
  noInputControl: "no select, radio group or checkbox in the view for the input-change probe to change",
  clockNeedsFreshLoad: "needs the page loaded again in a context of its own with a fake clock, and its timers fast-forwarded for up to 20 hours (the clock-advance probe of a planned run); audit works on the team's page as it is, so it doesn't offer that probe in v1",
  consequenceNeedsPlannedRun: "needs the controls that pay or delete tagged on each view of a planned run (the executor's consequence tags, then a model pass); audit doesn't tag them in v1, and no run ever presses one",
  speechNeedsPlannedRun: "needs the speech-check probe of a planned run, which starts each audio and video element by keyboard and transcribes its audio on the machine with whisper-cli; audit doesn't offer it in v1",
};

/**
 * Rules whose probe audit never offers, with the reason (decision #103). Each is listed as
 * not_tested whenever it is loaded, whatever the call offers, and needs no entry in needs.ts.
 */
export const NOT_OFFERED: Readonly<Record<string, string>> = {
  "rule.timing.page-timer": PROBE_REASONS.clockNeedsFreshLoad,
  // The tags come from the executor's step loop (decision #104), which audit doesn't run (issue #181).
  "rule.forms.error-prevention": PROBE_REASONS.consequenceNeedsPlannedRun,
  // The speech test plays the team's media and runs whisper-cli (decisions #275 and #286).
  "rule.media.speech-text": PROBE_REASONS.speechNeedsPlannedRun,
};

const NO_TRAP = "rule.keyboard.no-trap";
const PASTE_ALLOWED = "rule.auth.paste-allowed";
const CONTENT_ON_HOVER = "rule.hover.content-on-hover";
const WIDGET_RULES = ["rule.keyboard.widget-keys", "rule.controls.state-exposed"];
const ON_INPUT = "rule.context.on-input";

/**
 * Adds the view facts (decision #93) to the view audit recorded. Unlike the probes above it runs on
 * every call, with no opt-in: it only reads the page (title, language on <html>, media state and
 * in-page links) and sends no input. Media playing with sound makes it wait 3 s and read again.
 */
export async function addViewFacts(page: Page, observation: Observation): Promise<void> {
  observation.browser.facts = await readViewFacts(page);
}

/** Throws for a probe name audit doesn't know, so a typo never silently runs nothing. */
export function checkProbes(probes: readonly string[]): ViewProbe[] {
  const unknown = probes.filter((probe) => !VIEW_PROBES.includes(probe as ViewProbe));
  if (unknown.length > 0) throw new Error(`unknown probe ${unknown.map((probe) => `"${probe}"`).join(", ")}: audit's probes are ${listOf(VIEW_PROBES.map((probe) => `"${probe}"`))}`);
  return [...new Set(probes as ViewProbe[])];
}

const NEEDS_OF: Record<ViewProbe, Need[]> = { keyboard: ["keyboard", "keyboard-focus"], paste: ["paste"], hover: ["hover"], widgets: ["widgets"], inputs: ["inputs"] };

/** What each probe offers the checks. */
export function needsOf(probes: readonly ViewProbe[]): Need[] {
  return probes.flatMap((probe) => NEEDS_OF[probe]);
}

export interface Probed {
  observations: Observation[];
  report: ProbeReport;
  /** Rules that ran but that the probes couldn't test here, by rule id, with the reason. */
  untested: Map<string, string>;
}

const sameScroll = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];

async function scrollOf(page: Page): Promise<[number, number]> {
  return page.evaluate(() => [scrollX, scrollY] as [number, number]);
}

/**
 * Runs `probes` from the view in `view`, the tree audit recorded before any input. `context` is the
 * call's; each probe's observation takes the next step id and the scenario of what it does.
 */
export async function runProbes(page: Page, context: ObserveContext, view: CapturedTree, probes: readonly ViewProbe[]): Promise<Probed> {
  const startFocus = await focusedBackendId(page);
  const startScroll: [number, number] = [view.snapshot.scroll.x, view.snapshot.scroll.y];
  const fields = fieldKeys(view);
  const valuesBefore = await fieldValueFacts(page, view, fields);
  const observations: Observation[] = [];
  const untested = new Map<string, string>();
  const report: ProbeReport = { ran: [...probes], focusRestored: true, scrollRestored: true, fieldsRestored: true };

  const focusable = Object.values(view.snapshot.nodes).filter((node) => node.states.focusable).length;
  const putBack = async () => {
    const { returned } = await returnFocus(page, startFocus, 2 * focusable + 10);
    if (!returned) report.focusRestored = false;
    // Restoring scroll is a measurement step, not input: it moves no focus.
    await scrollTo(page, startScroll);
    if (!sameScroll(await scrollOf(page), startScroll)) report.scrollRestored = false;
  };
  const step = async (scenario: Scenario, run: () => Promise<{ observation: Observation }>) => {
    context.scenario = scenario;
    observations.push((await run()).observation);
    await putBack();
  };

  const initialScenario = context.scenario;
  try {
    if (probes.includes("keyboard")) {
      await step("keyboard-traversal", () => observeTraversal(page, context));
      const dialogs = openModalDialogs(view);
      if (dialogs.length === 0) untested.set(NO_TRAP, PROBE_REASONS.noOpenDialog);
      for (const dialog of dialogs) {
        const tree = await captureTree(page);
        if (!openModalDialogs(tree).includes(dialog)) {
          untested.set(NO_TRAP, PROBE_REASONS.dialogClosed);
          continue;
        }
        await step("open-dialog", () => observeOpenDialog(page, context, dialog, tree));
      }
    }
    if (probes.includes("paste")) {
      const tree = await captureTree(page);
      const candidates = fieldKeys(tree).filter((key) => pasteApplies(tree.snapshot.nodes[key]!));
      const facts = await fieldValueFacts(page, tree, candidates);
      const empty = candidates.filter((key) => facts.get(key)?.empty === true);
      if (empty.length > 0) await step("fill-form", () => observePaste(page, context, empty, tree));
      if (empty.length < candidates.length) untested.set(PASTE_ALLOWED, PROBE_REASONS.fieldHasValue);
      else if (candidates.length === 0) untested.set(PASTE_ALLOWED, PROBE_REASONS.noPasteField);
    }
    if (probes.includes("hover")) {
      await step("initial-state", () => observeHover(page, context));
      if (observations.at(-1)!.browser.probes.length === 0) untested.set(CONTENT_ON_HOVER, PROBE_REASONS.noHoverContent);
    }
    if (probes.includes("widgets")) {
      await step("initial-state", () => observeWidgetKeys(page, context));
      if (observations.at(-1)!.browser.probes.length === 0) for (const ruleId of WIDGET_RULES) untested.set(ruleId, PROBE_REASONS.noWidget);
    }
    if (probes.includes("inputs")) {
      await step("fill-form", () => observeInputChange(page, context));
      const probe = observations.at(-1)!.browser.probes[0];
      if (probe?.kind === "input-change" && probe.changes.length === 0 && probe.skipped.length === 0) untested.set(ON_INPUT, PROBE_REASONS.noInputControl);
    }
  } finally {
    context.scenario = initialScenario;
  }

  const now = await captureTree(page);
  const valuesAfter = await fieldValueFacts(page, now, fields);
  report.fieldsRestored = [...valuesBefore].every(([key, before]) => valuesAfter.get(key)?.digest === before.digest);
  return { observations, report, untested };
}

/** A not_tested entry for each rule in `untested` that ran, so a rule the probes couldn't reach is never silently absent. */
export function probeNotTested(rules: RuleRegistry, ran: readonly Check[], untested: ReadonlyMap<string, string>): NotTested[] {
  return [...untested].flatMap(([ruleId, reason]) => {
    const check = ran.find((candidate) => candidate.ruleId === ruleId);
    if (!check) return [];
    const rule = rules.get(check.ruleId, check.ruleVersion)!;
    return [{ ruleId, ruleVersion: rule.version, criteria: [...rule.wcag], reason }];
  });
}

/** The sentence a result's message gets when a probe couldn't put the page back. Empty when it could. */
export function restoreNote(report: ProbeReport | undefined): string {
  if (!report) return "";
  const left = [!report.focusRestored && "focus", !report.scrollRestored && "the scroll position", !report.fieldsRestored && "the fields' values"].filter(Boolean) as string[];
  if (left.length === 0) return "";
  return ` The probes couldn't put back ${listOf(left)}.`;
}
