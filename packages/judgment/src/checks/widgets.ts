// Checks over the widget probes and ARIA tables (decision 0059): the widget-keys probe for 2.1.1 and
// 4.1.2, the dialog-focus probe for 2.4.3, and the view's tree for 1.3.1. They are exported as
// WIDGET_CHECKS but are not in CHECKS: judge() throws for a check whose rule isn't loaded, and the
// rule files land in their own card. A widget verdict is at most suspected: the probe presses the
// common keys only, and a widget may answer others. The table verdict reads the tree alone.

import type { A11yNode, A11ySnapshot, ProbeResult } from "@ally-ai/shared";
import { probesOf } from "../judge.ts";
import type { Check, CheckResult } from "../types.ts";
import { describe, firstSightings, isWithin, result } from "./util.ts";

type WidgetKeys = Extract<ProbeResult, { kind: "widget-keys" }>;

const ITEM_WORDS: Record<WidgetKeys["widget"], string> = { tablist: "tab", listbox: "option", combobox: "option", "menu-button": "menu item" };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const keysTried = (probe: WidgetKeys) => [...new Set(probe.presses.map((press) => press.press))].join(", ");

/** rule.keyboard.widget-keys v1 (2.1.1): an item of a widget that neither Tab nor the widget's keys reach. */
export const widgetKeys: Check = {
  ruleId: "rule.keyboard.widget-keys",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      for (const probe of probesOf(observation, "widget-keys")) {
        const node = snapshot.nodes[probe.key];
        if (!node) continue;
        const base = { observation, element: { key: node.key, snapshot }, evidence: probe.evidence, strength: "browser_interaction" as const };
        const word = ITEM_WORDS[probe.widget];
        const opener = probe.widget === "combobox" || probe.widget === "menu-button";
        const push = (verdict: CheckResult["verdict"], observed: string) => out.push(result(this, rule, { ...base, verdict, observed }));

        // Not reached with Tab at all: none of it can be operated from the keyboard.
        if (probe.tabReached.length === 0) {
          if (probe.tabComplete) push("suspected_failure", `Tab goes all the way round the page without reaching ${describe(node)}${probe.items.length > 0 ? ` or any of its ${plural(probe.items.length, word)}` : ""}`);
          else push("inconclusive", `Tab didn't reach ${describe(node)} before the probe's cap of stops, so whether it is in the Tab order isn't known`);
          continue;
        }
        if (!probe.entered) {
          push("inconclusive", `Tab reached ${describe(node)} once, but couldn't put focus back on it to try its keys`);
          continue;
        }
        if (opener && !probe.popup?.opened) {
          push("inconclusive", `${describe(node)} opened no popup with ${probe.widget === "combobox" ? "Alt+ArrowDown or ArrowDown" : "Enter or ArrowDown"}, so its ${word}s, if any, weren't tried`);
          continue;
        }
        if (probe.items.length === 0) continue;

        // Reached: by Tab, made current by a key (focus, aria-activedescendant, aria-selected), or
        // highlighted by a key without being exposed, which is 4.1.2's question and not this one's.
        const reached = new Set([...probe.tabReached, ...probe.keyReached, ...probe.restyled]);
        const missed = probe.items.filter((item) => !reached.has(item));
        if (missed.length === 0) {
          push("pass", `every one of the ${plural(probe.items.length, word)} of ${describe(node)} is reached with Tab or with ${keysTried(probe)}`);
        } else if (!probe.tabComplete && !opener) {
          // A tab or option Tab didn't reach may lie past the walk's cap.
          push("inconclusive", `${plural(missed.length, word)} of ${describe(node)} weren't reached, but Tab stopped at the probe's cap before going round the page`);
        } else if (probe.widget === "combobox" && missed.length === probe.items.length) {
          // A combobox's options may be reached by typing, which the probe never does.
          push("inconclusive", `${keysTried(probe)} reached none of the ${plural(probe.items.length, word)} of ${describe(node)}; typing, which the probe doesn't try, may reach them`);
        } else {
          push("suspected_failure", `${plural(missed.length, word)} of the ${probe.items.length} of ${describe(node)} can't be reached: ${opener ? "" : "Tab skips them, and "}${keysTried(probe)} don't move to them`);
        }
      }
    }
    return out;
  },
};

/** rule.focus.dialog v1 (2.4.3): focus moves into an opened modal dialog, and back to its opener when it closes. */
export const dialogFocus: Check = {
  ruleId: "rule.focus.dialog",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      for (const probe of probesOf(observation, "dialog-focus")) {
        const opener = snapshot.nodes[probe.openerKey];
        if (!opener) continue;
        const base = { observation, element: { key: opener.key, snapshot }, evidence: probe.evidence, strength: "browser_interaction" as const };
        const push = (verdict: CheckResult["verdict"], observed: string) => out.push(result(this, rule, { ...base, verdict, observed }));
        const opened = `Enter on ${describe(opener)} opened a ${probe.modal ? "modal " : ""}dialog`;

        // A non-modal dialog may leave focus where it was by design.
        if (!probe.modal) {
          push("inconclusive", `${opened} that isn't modal, so whether focus must move into it depends on its design`);
          continue;
        }
        const failed: string[] = [];
        if (!probe.focusInside) failed.push("focus stayed outside it");
        if (probe.focusReturned === false) failed.push("when Escape closed it, focus didn't go back to the opener");
        if (failed.length > 0) {
          push("suspected_failure", `${opened}; ${failed.join("; ")}`);
          continue;
        }
        if (!probe.closedByEscape) {
          push("inconclusive", `${opened} and focus moved into it, but Escape didn't close it, so where focus goes on close wasn't tested`);
          continue;
        }
        push("pass", `${opened}, focus moved into it, and when Escape closed it focus went back to the opener`);
      }
    }
    return out;
  },
};

/** rule.controls.state-exposed v1 (4.1.2): an opened popup is exposed by expanded, and the active option by focus, aria-activedescendant or aria-selected. */
export const stateExposed: Check = {
  ruleId: "rule.controls.state-exposed",
  ruleVersion: 1,
  emits: ["suspected_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    for (const observation of observations) {
      const snapshot = observation.browser.after;
      for (const probe of probesOf(observation, "widget-keys")) {
        const node = snapshot.nodes[probe.key];
        const popup = probe.popup;
        // A tab list exposes its current tab by focus; nothing here applies to it.
        if (!node || probe.widget === "tablist" || !probe.entered) continue;
        if ((probe.widget === "combobox" || probe.widget === "menu-button") && !popup?.opened) continue;
        if (probe.items.length === 0) continue;
        const base = { observation, element: { key: node.key, snapshot }, evidence: probe.evidence, strength: "browser_interaction" as const };
        const push = (verdict: CheckResult["verdict"], observed: string) => out.push(result(this, rule, { ...base, verdict, observed }));
        const word = ITEM_WORDS[probe.widget];

        const failed: string[] = [];
        if (popup) {
          if (popup.expandedOpen !== true) failed.push(`${popup.openedWith} opened its popup, but it ${popup.expandedOpen === false ? "still exposes expanded false" : "exposes no expanded state"}`);
          else if (popup.closedWithEscape && popup.expandedClosed === true) failed.push("Escape closed its popup, but it still exposes expanded true");
        }
        // The keys moved a highlight among the items, yet no item was exposed as the current one.
        const highlighted = probe.restyled.length > 0;
        if (highlighted && probe.keyReached.length === 0) failed.push(`${keysTried(probe)} changed how its ${word}s look, but no ${word} became focused, aria-activedescendant or aria-selected`);
        if (failed.length > 0) {
          push("suspected_failure", `${describe(node)}: ${failed.join("; ")}`);
          continue;
        }
        if (probe.keyReached.length === 0) {
          push("inconclusive", `${keysTried(probe)} changed nothing visible or exposed among the ${plural(probe.items.length, word)} of ${describe(node)}, so whether it exposes the current ${word} can't be told`);
          continue;
        }
        push("pass", `${describe(node)}${popup ? " exposes expanded while its popup is open, and" : ""} exposes the current ${word} as the keys move`);
      }
    }
    return out;
  },
};

const TABLE_ROLES = new Set(["table", "grid", "treegrid"]);
const CELL_ROLES = new Set(["cell", "gridcell", "columnheader", "rowheader"]);

/** The rows of `table` that aren't inside a table nested in it. */
function rowsOf(snapshot: A11ySnapshot, table: string): A11yNode[] {
  return snapshot.order
    .filter((key) => key !== table && snapshot.nodes[key]!.role === "row" && isWithin(snapshot, key, table))
    .filter((key) => !snapshot.order.some((other) => other !== table && TABLE_ROLES.has(snapshot.nodes[other]!.role) && isWithin(snapshot, other, table) && isWithin(snapshot, key, other)))
    .map((key) => snapshot.nodes[key]!);
}

/** A row's children that carry content outside any cell: text with words in it, or any other node. */
function contentOutsideCells(snapshot: A11ySnapshot, row: A11yNode): A11yNode[] {
  return row.children.map((key) => snapshot.nodes[key]!).filter((child) => !CELL_ROLES.has(child.role) && !(child.role === "StaticText" && !child.name.trim()));
}

/** rule.tables.structure v1 (1.3.1): every row of an ARIA table or grid holds its content in cell or header roles. */
export const tableStructure: Check = {
  ruleId: "rule.tables.structure",
  ruleVersion: 1,
  emits: ["confirmed_failure", "pass", "inconclusive"],
  run(observations, rule) {
    const out: CheckResult[] = [];
    // A table is judged once per run, in the first view it appears in. Only ARIA tables: a native
    // table's rows always get cell roles from the browser.
    for (const { observation, snapshot, node } of firstSightings(observations)) {
      if (!TABLE_ROLES.has(node.role) || !TABLE_ROLES.has(node.dom?.attributes.role ?? "")) continue;
      const base = { observation, element: { key: node.key, snapshot }, strength: "dom" as const };
      const push = (verdict: CheckResult["verdict"], observed: string) => out.push(result(this, rule, { ...base, verdict, observed }));
      const rows = rowsOf(snapshot, node.key);
      if (rows.length === 0) {
        push("inconclusive", `${describe(node)} has no row role inside it, so there are no rows to check`);
        continue;
      }
      const broken = rows.filter((row) => contentOutsideCells(snapshot, row).length > 0);
      if (broken.length > 0) {
        const sample = contentOutsideCells(snapshot, broken[0]!).slice(0, 3).map(describe).join(", ");
        push("confirmed_failure", `${plural(broken.length, "row")} of the ${rows.length} in ${describe(node)} hold content outside any cell or header role (the first: ${sample})`);
        continue;
      }
      push("pass", `every one of the ${plural(rows.length, "row")} in ${describe(node)} holds its content in cell or header roles`);
    }
    return out;
  },
};

/** Exported, not in CHECKS: their rules aren't in kb/rules yet. */
export const WIDGET_CHECKS: Check[] = [widgetKeys, dialogFocus, stateExposed, tableStructure];
