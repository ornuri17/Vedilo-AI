// The page script of adjudicate.html (feature #26, card #65): saving, restoring, exporting and
// loading judgments, as the designer's UX spec on #26 lays out ("States", "Keyboard and screen
// reader"). It is plain JavaScript in a string, not a stringified TypeScript function, so the bytes
// are the same under every transpiler (tsx and vitest add different helpers) and the page's
// Content-Security-Policy can allow it by its hash (page.ts).
//
// The script reads everything it needs from the page's own markup: the set id from `body[data-set]`
// (and `body[data-round]` on a tie-break page), the issues from the `article.issue` elements, in
// page order. It never reads or writes anything but
// this page, its `localStorage` entry and the file the reviewer chooses.
//
// Rules it keeps:
// - one outcome per issue: the saved choice is the only one that counts, a moved radio is a change
//   that isn't saved yet, and export refuses while one is open;
// - announcements go through the one live region (`#announcer`), one sentence per action;
// - focus moves only to the first radio after an empty save, to the error box's heading after a
//   blocked export, and to an issue's heading when a link goes there;
// - text from the page or a loaded file is set with `textContent`, never parsed as HTML.

import { ADJUDICATION_FORMAT, CHOICES, ISSUE_ID, NOTE_MAX, SET_ID, type Choice } from "./schema.ts";

/** How a choice reads: `label` on the radio and in sentences, `short` in the issue list ("✓ Real"). */
export type ChoiceWords = Record<Choice, { label: string; short: string }>;

/** The key of a set's judgments in `localStorage`: the prefix and the set id, then "/tie-break" on a tie-break page. */
export const STORAGE_PREFIX = "ally-ai.adjudication/";

export const MESSAGES = {
  emptySave: "Choose one of the three judgments, then press Save judgment.",
  storageWarning: "This browser can't keep your judgments if you close this page. Keep it open until you have exported your file.",
  exportBlocked: "You can't export yet",
  enterName: "Enter your name.",
  differentSet: "This file is for a different set of issues. Nothing was loaded.",
  notJudgments: "This isn't a judgments file from this review. Nothing was loaded.",
  noFile: "Choose your judgments file first. Nothing was loaded.",
  changed: "Changed, not saved yet",
} as const;

/** The script's source. The same arguments give the same bytes. */
export function pageScript(choices: ChoiceWords): string {
  const data = JSON.stringify({ choices, order: CHOICES, format: ADJUDICATION_FORMAT, noteMax: NOTE_MAX, issueId: ISSUE_ID.source, setId: SET_ID.source, prefix: STORAGE_PREFIX, messages: MESSAGES });
  // The data goes inside a <script> element, so it must not be able to close it.
  if (/<\/script|<!--/i.test(data)) throw new Error("page script data would end the script element");
  return SCRIPT.replace("__DATA__", data);
}

const SCRIPT = String.raw`(function () {
"use strict";
var D = __DATA__;
var M = D.messages;
var doc = document;
var byIdEl = function (id) { return doc.getElementById(id); };
var setId = doc.body.getAttribute("data-set") || "";
var announcer = byIdEl("announcer");

// ----- the issues, in page order ---------------------------------------------------------
var issues = Array.prototype.map.call(doc.querySelectorAll("article.issue"), function (article, index) {
  var heading = article.querySelector("h2");
  var prefix = heading.querySelector(".visually-hidden");
  var title = heading.textContent.slice(prefix ? prefix.textContent.length : 0);
  var id = heading.id;
  return {
    id: id, k: index + 1, title: title,
    radios: Array.prototype.slice.call(article.querySelectorAll('input[type="radio"]')),
    note: byIdEl(id + "-note"), pill: byIdEl(id + "-status"), row: byIdEl(id + "-row-status"),
    error: byIdEl(id + "-choice-error"), saved: byIdEl(id + "-saved"), save: article.querySelector("button.save")
  };
});
var n = issues.length;
var issueById = {};
issues.forEach(function (issue) { issueById[issue.id] = issue; });
/** id -> { choice, note }: what counts, and the only thing export writes. */
var saved = {};

// ----- small helpers ---------------------------------------------------------------------
function el(tag, attrs, children) {
  var node = doc.createElement(tag);
  Object.keys(attrs || {}).forEach(function (name) { node.setAttribute(name, attrs[name]); });
  (children || []).forEach(function (child) { node.appendChild(typeof child === "string" ? doc.createTextNode(child) : child); });
  return node;
}
function icon(text) { return el("span", { "aria-hidden": "true" }, [text]); }
function fill(node, children) {
  while (node.firstChild) node.removeChild(node.firstChild);
  children.forEach(function (child) { node.appendChild(typeof child === "string" ? doc.createTextNode(child) : child); });
}
function plural(count, one, many) { return count === 1 ? one : many; }
var announceTimer = 0;
/** One sentence in the live region. It is emptied first, so the same sentence twice is read twice. */
function announce(text) {
  announcer.textContent = "";
  clearTimeout(announceTimer);
  announceTimer = setTimeout(function () { announcer.textContent = text; }, 50);
}
function checkedChoice(issue) {
  for (var i = 0; i < issue.radios.length; i++) if (issue.radios[i].checked) return issue.radios[i].value;
  return null;
}
function hasChange(issue) {
  var entry = saved[issue.id];
  return !!entry && (checkedChoice(issue) !== entry.choice || issue.note.value !== entry.note);
}
function doneCount() { return issues.filter(function (issue) { return saved[issue.id]; }).length; }
/** The first issue not judged after issue k (wrapping round), or the first one at all. */
function nextOpen(after) {
  for (var step = 1; step <= n; step++) {
    var issue = issues[((after || 0) + step - 1) % n];
    if (!saved[issue.id]) return issue;
  }
  return null;
}

// ----- storage ---------------------------------------------------------------------------
// A tie-break page has the first page's set id and issue ids, so it keeps its judgments apart:
// it must not show a first-round judgment saved in this browser, nor replace one.
var round = doc.body.getAttribute("data-round");
var key = D.prefix + setId + (round ? "/" + round : "");
var storage = null;
try {
  var probe = window.localStorage;
  probe.setItem(key + "/probe", "1");
  probe.removeItem(key + "/probe");
  storage = probe;
} catch (error) {
  storage = null;
}
var storageLine = byIdEl("storage-line");
function warnStorage() {
  storage = null;
  storageLine.className = "storage warning";
  fill(storageLine, [icon("⚠ "), M.storageWarning]);
}
function persist() {
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify({ setId: setId, judgments: listSaved() }));
  } catch (error) {
    warnStorage();
  }
}
function listSaved() {
  return issues.filter(function (issue) { return saved[issue.id]; }).map(function (issue) {
    var entry = saved[issue.id];
    var item = { id: issue.id, choice: entry.choice };
    if (entry.note.trim() !== "") item.note = entry.note;
    return item;
  });
}
/** Judgments read from storage or a file: every id on this page at most once, a page choice, a note in bounds. Anything else: null. */
function readJudgments(list) {
  if (!Array.isArray(list)) return null;
  var out = {};
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    if (Object.keys(item).some(function (name) { return name !== "id" && name !== "choice" && name !== "note"; })) return null;
    if (typeof item.id !== "string" || !issueById[item.id] || out[item.id]) return null;
    if (D.order.indexOf(item.choice) < 0) return null;
    if (item.note !== undefined && (typeof item.note !== "string" || item.note.length > D.noteMax)) return null;
    out[item.id] = { choice: item.choice, note: item.note || "" };
  }
  return out;
}
/** Puts the saved judgments into the radios and notes; an issue with none is cleared. */
function showSaved() {
  issues.forEach(function (issue) {
    var entry = saved[issue.id];
    issue.radios.forEach(function (radio) { radio.checked = !!entry && radio.value === entry.choice; });
    issue.note.value = entry ? entry.note : "";
  });
}

// ----- what the page shows ---------------------------------------------------------------
var title = doc.title.replace(/, \d+ judged$/, "");
var nextLink = byIdEl("next-open");
var skipLink = byIdEl("skip-link");
function renderIssue(issue) {
  var entry = saved[issue.id];
  if (!entry) {
    issue.pill.className = "pill";
    fill(issue.pill, [icon("○ "), "Not judged"]);
    fill(issue.row, ["Not judged"]);
    return;
  }
  if (hasChange(issue)) {
    issue.pill.className = "pill changed";
    fill(issue.pill, [M.changed]);
  } else {
    issue.pill.className = "pill judged";
    fill(issue.pill, [icon("✓ "), "Judged: " + D.choices[entry.choice].label]);
  }
  fill(issue.row, [icon("✓ "), D.choices[entry.choice].short]);
}
function render() {
  var done = doneCount();
  byIdEl("done-count").textContent = String(done);
  byIdEl("progress-fill").style.width = (100 * done / n) + "%";
  byIdEl("open-count").textContent = (n - done) + " not judged";
  var next = nextOpen(0);
  nextLink.setAttribute("href", next ? "#" + next.id : "#export-title");
  nextLink.textContent = next ? "Go to the next issue not judged" : "Go to export";
  skipLink.setAttribute("href", next ? "#" + next.id : "#export-title");
  skipLink.textContent = next ? "Skip to the next issue not judged" : "Skip to export";
  doc.title = title + ", " + done + " judged";
  issues.forEach(renderIssue);
}

// ----- save ------------------------------------------------------------------------------
function save(issue) {
  var choice = checkedChoice(issue);
  if (!choice) {
    issue.error.setAttribute("role", "alert");
    issue.error.className = "message error";
    fill(issue.error, [icon("⚠ "), M.emptySave]);
    issue.radios[0].focus();
    return;
  }
  issue.error.removeAttribute("role");
  fill(issue.error, []);
  saved[issue.id] = { choice: choice, note: issue.note.value };
  persist();
  render();
  var done = doneCount();
  var sentence = "Issue " + issue.k + " saved as " + D.choices[choice].label + ". " + done + " of " + n + " judged.";
  var next = nextOpen(issue.k);
  var link = next
    ? el("p", {}, [el("a", { href: "#" + next.id }, ["Next issue not judged: issue " + next.k])])
    : el("p", {}, ["All " + n + " are judged. ", el("a", { href: "#export-title" }, ["Go to export"])]);
  issue.saved.className = "message ok";
  fill(issue.saved, [el("p", {}, [icon("✓ "), sentence]), link]);
  announce(sentence);
}

// ----- export ----------------------------------------------------------------------------
var nameInput = byIdEl("reviewer-name");
var nameError = byIdEl("reviewer-name-error");
var exportErrors = byIdEl("export-errors");
var exportDone = byIdEl("export-done");
/** The name as it can go in a file name: a to z, digits and dashes, at most 40 characters. */
function slug(name) {
  var out = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return out || "reviewer";
}
function blockExport(name, open, changed) {
  var items = [];
  if (!name) items.push(el("li", {}, [el("a", { href: "#reviewer-name" }, [M.enterName])]));
  open.forEach(function (issue) { items.push(el("li", {}, [el("a", { href: "#" + issue.id }, ["Issue " + issue.k + " is not judged: " + issue.title])])); });
  changed.forEach(function (issue) { items.push(el("li", {}, [el("a", { href: "#" + issue.id }, ["Issue " + issue.k + " has a change you haven't saved"])])); });
  var why = [];
  if (open.length > 0) why.push(open.length + " of " + n + " " + plural(n, "issue", "issues") + " " + plural(open.length, "is", "are") + " not judged.");
  if (changed.length > 0) why.push(changed.length + " " + plural(changed.length, "issue has", "issues have") + " a change you haven't saved.");
  if (!name) why.push("Your name is missing.");
  why.push(plural(items.length, "Fix this", "Fix these") + ", then press Export my judgments again.");
  var heading = el("h3", { id: "export-errors-title", tabindex: "-1" }, [M.exportBlocked]);
  fill(exportErrors, [el("div", { "class": "error-box", role: "group", "aria-labelledby": "export-errors-title" }, [heading, el("p", {}, [why.join(" ")]), el("ul", {}, items)])]);
  if (!name) {
    nameInput.setAttribute("aria-invalid", "true");
    nameInput.setAttribute("aria-describedby", "reviewer-name-error reviewer-name-hint");
    nameError.className = "message error";
    fill(nameError, [icon("⚠ "), M.enterName]);
  } else {
    clearNameError();
  }
  fill(exportDone, []);
  heading.focus();
}
function clearNameError() {
  nameInput.removeAttribute("aria-invalid");
  nameInput.setAttribute("aria-describedby", "reviewer-name-hint");
  fill(nameError, []);
}
function exportJudgments() {
  var name = nameInput.value.trim();
  var open = issues.filter(function (issue) { return !saved[issue.id]; });
  var changed = issues.filter(hasChange);
  if (!name || open.length > 0 || changed.length > 0) return blockExport(name, open, changed);
  fill(exportErrors, []);
  clearNameError();
  var file = { format: D.format, setId: setId, reviewer: name, exportedAt: new Date().toISOString(), judgments: listSaved() };
  var filename = "adjudication-" + setId + "-" + slug(name) + ".json";
  var url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2) + "\n"], { type: "application/json" }));
  var link = el("a", { href: url, download: filename, hidden: "" });
  doc.body.appendChild(link);
  link.click();
  doc.body.removeChild(link);
  setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  var sentence = "Downloaded " + filename + ". Send this file back to the person who sent you this page.";
  exportDone.className = "message ok";
  fill(exportDone, [el("p", {}, [icon("✓ "), sentence])]);
  announce(sentence);
}

// ----- load ------------------------------------------------------------------------------
var fileInput = byIdEl("load-file");
var loadMessage = byIdEl("load-message");
function loadSays(ok, sentence) {
  loadMessage.className = ok ? "message ok" : "message error";
  fill(loadMessage, [el("p", {}, [icon(ok ? "✓ " : "⚠ "), sentence])]);
  announce(sentence);
}
/** The judgments in a file, or the sentence that says why it can't be loaded. */
function readFile(text) {
  var file;
  try { file = JSON.parse(text); } catch (error) { return { refused: M.notJudgments }; }
  if (!file || typeof file !== "object" || Array.isArray(file) || file.format !== D.format) return { refused: M.notJudgments };
  if (typeof file.setId !== "string" || !new RegExp(D.setId).test(file.setId)) return { refused: M.notJudgments };
  if (file.setId !== setId) return { refused: M.differentSet };
  var known = ["format", "setId", "reviewer", "exportedAt", "judgments"];
  if (Object.keys(file).some(function (name) { return known.indexOf(name) < 0; })) return { refused: M.notJudgments };
  if (typeof file.reviewer !== "string" || file.reviewer.trim() === "" || typeof file.exportedAt !== "string") return { refused: M.notJudgments };
  var judgments = readJudgments(file.judgments);
  if (!judgments) return { refused: M.notJudgments };
  return { judgments: judgments, reviewer: file.reviewer, count: file.judgments.length };
}
function load() {
  fill(loadMessage, []);
  var chosen = fileInput.files && fileInput.files[0];
  if (!chosen) return loadSays(false, M.noFile);
  var name = chosen.name;
  chosen.text().then(function (text) {
    var result = readFile(text);
    if (result.refused) return loadSays(false, result.refused);
    saved = result.judgments;
    showSaved();
    issues.forEach(function (issue) {
      issue.error.removeAttribute("role");
      fill(issue.error, []);
      fill(issue.saved, []);
    });
    if (nameInput.value.trim() === "") nameInput.value = result.reviewer;
    persist();
    render();
    loadSays(true, "Loaded " + result.count + " " + plural(result.count, "judgment", "judgments") + " from " + name + ".");
  }, function () { loadSays(false, M.notJudgments); });
}

// ----- wiring ----------------------------------------------------------------------------
issues.forEach(function (issue) {
  issue.save.addEventListener("click", function () { save(issue); });
  var changed = function () { renderIssue(issue); };
  issue.radios.forEach(function (radio) { radio.addEventListener("change", changed); });
  issue.note.addEventListener("input", changed);
});
byIdEl("export-button").addEventListener("click", exportJudgments);
byIdEl("load-button").addEventListener("click", load);
// A link to an issue (or to export) moves focus to its heading, also when the address already ends in it
// and the browser doesn't move it. Only while focus is still on the link: never take it back from
// wherever the reviewer has gone since.
doc.addEventListener("click", function (event) {
  var link = event.target && event.target.closest ? event.target.closest('a[href^="#"]') : null;
  if (!link) return;
  var target = byIdEl(link.getAttribute("href").slice(1));
  if (!target) return;
  setTimeout(function () {
    var active = doc.activeElement;
    if (active === link || active === doc.body || active === null) target.focus();
  }, 0);
});
if (window.matchMedia && window.matchMedia("(min-width: 64rem)").matches) byIdEl("issue-list").open = true;

// ----- restore, before the statuses are first painted --------------------------------------
if (!storage) {
  warnStorage();
} else {
  try {
    var stored = JSON.parse(storage.getItem(key) || "null");
    var restored = stored && stored.setId === setId ? readJudgments(stored.judgments) : null;
    if (restored) saved = restored;
  } catch (error) {
    saved = {};
  }
}
showSaved();
render();
})();
`;
