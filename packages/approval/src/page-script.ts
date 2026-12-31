// The script of approve.html (#200; #68, Card 8): the match question, the flow ticks and their
// count, the No section, validation, the answers.json download and the live region, as the
// designer's UX spec on #68 lays them out ("States", "Keyboard and screen reader"). Plain
// JavaScript in a string, as decision 0036 does for the blind review page: the bytes are the same
// under tsx and vitest, so the page's Content-Security-Policy can allow it by its hash (page.ts).
//
// The script reads everything it needs from the page's own markup: the run folder from
// `body[data-dir]`, the flows from the `input[name="flow"]` checkboxes in page order, and the words
// of the match question from its legend. It is the same for every page, so its hash is too. It
// computes no hash and writes nothing but the answers.json the person downloads (decision #200).
//
// Rules it keeps:
// - the export is exactly `{ match, flows, missing, goal }`, which `parseAnswers` (approve.ts) accepts;
// - one live region (`#announcer`), one sentence per export; ticking and choosing announce nothing;
// - focus moves on its own only on a blocked export, to the error box's heading, and when a link in
//   that box is followed, to the control it names;
// - text from the page or the person is set with `textContent`, never parsed as HTML.

import { MAX_ANSWER_TEXT, MAX_MISSING_FLOWS } from "./limits.ts";

export const ANSWERS_FILE = "answers.json";

export const MESSAGES = {
  blockedTitle: "You can't export yet",
  blockedHint: "Fix these, then press Export my answers again.",
  noFlow: "Choose at least one flow, or answer \"No\" above.",
  tooManyMissing: `Keep it to ${MAX_MISSING_FLOWS} missing flows.`,
  lineTooLong: `Line {k} of the missing flows is longer than ${MAX_ANSWER_TEXT.toLocaleString("en-US")} characters.`,
  enterName: "Enter your name.",
  answer: "Answer \"{question}\"",
  downloaded: `Downloaded ${ANSWERS_FILE}`,
  moveIt: `Move it into the folder of this page (if your browser named it "answers (1).json", rename it), then run:`,
  thenRun: "Then run the approved plan:",
  nothingRuns: "Nothing runs until approve writes the approval.",
  declined: "Approve then saves your correction and approves nothing.",
  announced: `Downloaded ${ANSWERS_FILE}. Move it into the folder of this page, then run the approve command shown below.`,
  count: "{k} of {n} flows chosen",
} as const;

/** The script's source. Always the same bytes. */
export function pageScript(): string {
  const data = JSON.stringify({ messages: MESSAGES, file: ANSWERS_FILE, maxMissing: MAX_MISSING_FLOWS, maxText: MAX_ANSWER_TEXT });
  // The data goes inside a <script> element, so it must not be able to close it.
  if (/<\/script|<!--/i.test(data)) throw new Error("page script data would end the script element");
  return SCRIPT.replace("__DATA__", data);
}

const SCRIPT = String.raw`(function () {
"use strict";
var D = __DATA__;
var M = D.messages;
var doc = document;
var byId = function (id) { return doc.getElementById(id); };
var dir = doc.body.getAttribute("data-dir") || "";
var announcer = byId("announcer");
var yes = byId("match-yes");
var no = byId("match-no");
var question = byId("match-legend").textContent;
var flows = Array.prototype.slice.call(doc.querySelectorAll('input[name="flow"]'));
var count = byId("flow-count");
var flowsSection = byId("flows-section");
var noSection = byId("no-section");
var missing = byId("missing");
var goal = byId("goal");
var nameInput = byId("approver-name");
var exportButton = byId("export-button");
var exportErrors = byId("export-errors");
var exportDone = byId("export-done");

// ----- small helpers ---------------------------------------------------------------------
function el(tag, attrs, children) {
  var node = doc.createElement(tag);
  Object.keys(attrs || {}).forEach(function (name) { node.setAttribute(name, attrs[name]); });
  (children || []).forEach(function (child) { node.appendChild(typeof child === "string" ? doc.createTextNode(child) : child); });
  return node;
}
function fill(node, children) {
  while (node.firstChild) node.removeChild(node.firstChild);
  (children || []).forEach(function (child) { node.appendChild(typeof child === "string" ? doc.createTextNode(child) : child); });
}
var announceTimer = 0;
/** One sentence in the live region. It is emptied first, so the same sentence twice is read twice. */
function announce(text) {
  announcer.textContent = "";
  clearTimeout(announceTimer);
  announceTimer = setTimeout(function () { announcer.textContent = text; }, 50);
}
/** A word as a POSIX shell reads it: as is when it is only A-Za-z0-9/._-, else in single quotes. */
function quote(word) {
  if (/^[A-Za-z0-9\/._-]+$/.test(word)) return word;
  return "'" + word.replace(/'/g, "'\\''") + "'";
}
/** An option and its value; a value that starts with "-" is joined with "=", so it isn't read as an option. */
function option(name, value) {
  return value.charAt(0) === "-" ? name + "=" + quote(value) : name + " " + quote(value);
}

// ----- the match question and the flows --------------------------------------------------
function chosen() { return flows.filter(function (box) { return box.checked; }); }
function renderCount() {
  count.textContent = M.count.replace("{k}", String(chosen().length)).replace("{n}", String(flows.length));
}
function renderMatch() {
  var answeredNo = no.checked;
  flowsSection.hidden = answeredNo;
  noSection.hidden = !answeredNo;
}

// ----- validation ------------------------------------------------------------------------
/** The non-empty lines of the missing-flows field, trimmed, with each line's number in the field. */
function missingLines() {
  return missing.value.split("\n").map(function (line, index) { return { k: index + 1, text: line.trim() }; }).filter(function (line) { return line.text !== ""; });
}
var inline = {
  match: { box: byId("match-error"), field: null },
  flows: { box: byId("flows-error"), field: null },
  missing: { box: byId("missing-error"), field: missing },
  name: { box: byId("approver-name-error"), field: nameInput }
};
function clearInline() {
  Object.keys(inline).forEach(function (key) {
    var entry = inline[key];
    fill(entry.box, []);
    entry.box.className = "message";
    if (entry.field) {
      entry.field.removeAttribute("aria-invalid");
      entry.field.setAttribute("aria-describedby", entry.field.getAttribute("data-hint"));
    }
  });
}
function showInline(key, lines) {
  var entry = inline[key];
  entry.box.className = "message error";
  fill(entry.box, lines.map(function (line) { return el("p", {}, [el("span", { "aria-hidden": "true" }, ["⚠ "]), line]); }));
  if (entry.field) {
    entry.field.setAttribute("aria-invalid", "true");
    entry.field.setAttribute("aria-describedby", entry.box.id + " " + entry.field.getAttribute("data-hint"));
  }
}
/** Every fault, in page order, as { key, target, text }. */
function faults() {
  var list = [];
  var answeredNo = no.checked;
  if (!yes.checked && !answeredNo) list.push({ key: "match", target: "match-yes", text: M.answer.replace("{question}", question) });
  if (yes.checked && chosen().length === 0) list.push({ key: "flows", target: flows.length > 0 ? flows[0].id : "match-no", text: M.noFlow });
  if (!answeredNo) {
    var lines = missingLines();
    if (lines.length > D.maxMissing) list.push({ key: "missing", target: "missing", text: M.tooManyMissing });
    lines.forEach(function (line) {
      if (line.text.length > D.maxText) list.push({ key: "missing", target: "missing", text: M.lineTooLong.replace("{k}", String(line.k)) });
    });
  }
  if (nameInput.value.trim() === "") list.push({ key: "name", target: "approver-name", text: M.enterName });
  return list;
}
function block(list) {
  clearInline();
  var byKey = {};
  list.forEach(function (fault) { (byKey[fault.key] = byKey[fault.key] || []).push(fault.text); });
  Object.keys(byKey).forEach(function (key) { showInline(key, byKey[key]); });
  var heading = el("h3", { id: "export-errors-title", tabindex: "-1" }, [M.blockedTitle]);
  var items = list.map(function (fault) { return el("li", {}, [el("a", { href: "#" + fault.target, "data-focus": fault.target }, [fault.text])]); });
  fill(exportErrors, [el("div", { "class": "error-box", role: "group", "aria-labelledby": "export-errors-title" }, [heading, el("p", {}, [M.blockedHint]), el("ul", {}, items)])]);
  fill(exportDone, []);
  exportDone.className = "message";
  heading.focus();
}

// ----- export ----------------------------------------------------------------------------
function answers() {
  if (no.checked) return { match: "no", flows: [], missing: [], goal: goal.value.replace(/\s+/g, " ").trim() };
  return {
    match: "yes",
    // In plan order, which the groups on the page don't keep.
    flows: chosen().sort(function (a, b) { return Number(a.getAttribute("data-index")) - Number(b.getAttribute("data-index")); }).map(function (box) { return box.value; }),
    missing: missingLines().map(function (line) { return line.text; }),
    goal: ""
  };
}
function download(file) {
  var url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2) + "\n"], { type: "application/json" }));
  var link = el("a", { href: url, download: D.file, hidden: "" });
  doc.body.appendChild(link);
  link.click();
  doc.body.removeChild(link);
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
}
/** A command in a pre, with each option kept on one line: a browser may break after a hyphen. The text is unchanged. */
function commandBlock(id, text) {
  var pre = el("pre", { id: id }, []);
  text.split(/(--(?:[a-z]+=?)?)/).forEach(function (part) {
    if (part) pre.appendChild(/^--/.test(part) ? el("span", { "class": "nobreak" }, [part]) : doc.createTextNode(part));
  });
  return pre;
}
function exported(file, name) {
  var approveCommand = "npm run discover -- approve " + option("--dir", dir) + " " + option("--answers", dir + "/" + D.file) + " " + option("--by", name);
  var children = [
    el("p", { "class": "done-title" }, [el("span", { "aria-hidden": "true" }, ["✓ "]), M.downloaded]),
    el("p", {}, [M.moveIt]),
    commandBlock("approve-command", approveCommand)
  ];
  if (file.match === "yes") {
    children.push(el("p", {}, [M.thenRun]), commandBlock("run-command", "npm run discover -- run " + option("--dir", dir)), el("p", {}, [M.nothingRuns]));
  } else {
    children.push(el("p", {}, [M.declined]));
  }
  exportDone.className = "message done-box";
  fill(exportDone, children);
}
function exportAnswers() {
  var list = faults();
  if (list.length > 0) return block(list);
  clearInline();
  fill(exportErrors, []);
  var file = answers();
  download(file);
  exported(file, nameInput.value.trim());
  announce(M.announced);
}

// ----- wiring ----------------------------------------------------------------------------
yes.addEventListener("change", renderMatch);
no.addEventListener("change", renderMatch);
flows.forEach(function (box) { box.addEventListener("change", renderCount); });
exportButton.addEventListener("click", exportAnswers);
// A link in the error box focuses the control it names, which the browser doesn't do for a fragment.
exportErrors.addEventListener("click", function (event) {
  var link = event.target && event.target.closest ? event.target.closest("a[data-focus]") : null;
  if (!link) return;
  var target = byId(link.getAttribute("data-focus"));
  if (!target) return;
  event.preventDefault();
  target.focus();
  if (target.scrollIntoView) target.scrollIntoView({ block: "center" });
});
renderMatch();
renderCount();
})();
`;
