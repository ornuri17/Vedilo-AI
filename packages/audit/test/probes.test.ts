// The probe helpers that need no browser: the probe names, the screenshot gate and the sentence a
// result gets when the page couldn't be put back.

import { MemoryEvidenceStore } from "@ally-ai/capture";
import { describe, expect, it } from "vitest";
import { checkProbes, needsOf, restoreNote } from "../src/probes.ts";
import { screenshotGate } from "../src/scrub.ts";

describe("checkProbes", () => {
  it("takes the known probes once each and refuses any other name", () => {
    expect(checkProbes(["paste", "keyboard", "paste", "hover", "widgets", "inputs"])).toEqual(["paste", "keyboard", "hover", "widgets", "inputs"]);
    expect(checkProbes([])).toEqual([]);
    expect(() => checkProbes(["keyboard", "mouse"])).toThrow(/unknown probe "mouse": audit's probes are "keyboard", "paste", "hover", "widgets" and "inputs"$/);
  });

  it("gives the keyboard probe both keyboard needs, and the paste, hover, widgets and inputs probes their own", () => {
    expect(needsOf(["keyboard"])).toEqual(["keyboard", "keyboard-focus"]);
    expect(needsOf(["paste"])).toEqual(["paste"]);
    expect(needsOf(["hover"])).toEqual(["hover"]);
    expect(needsOf(["widgets"])).toEqual(["widgets"]);
    expect(needsOf(["inputs"])).toEqual(["inputs"]);
  });
});

describe("screenshotGate", () => {
  it("keeps no screenshot when they are off, and says so before one is stored", async () => {
    const inner = new MemoryEvidenceStore("run_gate");
    const store = screenshotGate(inner, false);
    expect(store.accepts?.("screenshot")).toBe(false);
    expect(store.accepts?.("tree_diff")).toBe(true);
    await expect(store.put("screenshot", "focus.png", new Uint8Array([1, 2]))).rejects.toThrow(/screenshots are off/);
    await store.put("tree_diff", "note.txt", "kept");
    expect([...inner.items.keys()]).toEqual(["run_gate/tree_diff/note.txt"]);
  });

  it("passes everything through when screenshots are on", async () => {
    const inner = new MemoryEvidenceStore("run_gate_on");
    const store = screenshotGate(inner, true);
    expect(store.accepts?.("screenshot") ?? true).toBe(true);
    await store.put("screenshot", "focus.png", new Uint8Array([1, 2]));
    expect([...inner.items.keys()]).toEqual(["run_gate_on/screenshot/focus.png"]);
  });
});

describe("restoreNote", () => {
  const all = { ran: ["keyboard" as const], focusRestored: true, scrollRestored: true, fieldsRestored: true };
  it("adds nothing when the page was put back or no probe ran", () => {
    expect(restoreNote(all)).toBe("");
    expect(restoreNote(undefined)).toBe("");
  });
  it("names what couldn't be put back", () => {
    expect(restoreNote({ ...all, focusRestored: false })).toBe(" The probes couldn't put back focus.");
    expect(restoreNote({ ...all, focusRestored: false, scrollRestored: false, fieldsRestored: false })).toBe(" The probes couldn't put back focus, the scroll position and the fields' values.");
  });
});
