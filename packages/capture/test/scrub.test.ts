import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { A11ySnapshot } from "@vedilo/shared";
import { LocalEvidenceStore, assignKeys, scrubJson, scrubSnapshot, scrubText } from "../src/index.ts";

describe("scrubText", () => {
  it("masks email addresses, one-time codes and tokens", () => {
    expect(scrubText("Sent to ada.lovelace+test@example.co.uk now")).toBe("Sent to [email] now");
    expect(scrubText("Your code is 482913.")).toBe("Your code is [code].");
    expect(scrubText("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl end")).toBe("token [token] end");
    expect(scrubText("session=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8")).toBe("session=[token]");
  });

  it("leaves ordinary text, years and short numbers alone", () => {
    for (const text of ["© 2026 Brightlane", "At least 8 characters, including a number.", "Step 2 of 2", "Order 12-3456-78"]) {
      expect(scrubText(text)).toBe(text);
    }
  });
});

describe("scrubJson and scrubSnapshot", () => {
  it("scrubs nested strings and replaces password values outright", () => {
    expect(scrubJson({ a: ["x@example.com", { b: "123456" }], n: 5 })).toEqual({ a: ["[email]", { b: "[code]" }], n: 5 });
    const snapshot = {
      nodes: {
        p: { value: "hunter2", dom: { attributes: { type: "password" } } },
        e: { value: "ada@example.com", dom: { attributes: { type: "email" } } },
      },
    } as unknown as A11ySnapshot;
    const scrubbed = scrubSnapshot(snapshot);
    expect(scrubbed.nodes.p!.value).toBe("[password]");
    expect(scrubbed.nodes.e!.value).toBe("[email]");
    expect(snapshot.nodes.p!.value).toBe("hunter2"); // the input is not modified
  });
});

describe("LocalEvidenceStore", () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it("writes scrubbed evidence and returns its storage key", async () => {
    const root = mkdtempSync(join(tmpdir(), "vedilo-evidence-"));
    dirs.push(root);
    const store = new LocalEvidenceStore(root, "run_1");
    const ref = await store.putJson("tree_diff", "step-1.json", { observed: "error for ada@example.com" });
    expect(ref).toEqual({ kind: "tree_diff", ref: "run_1/tree_diff/step-1.json" });
    expect(readFileSync(join(root, ref.ref), "utf8")).toContain("error for [email]");
    const text = await store.put("trace_step", "s1.txt", "code 654321");
    expect(readFileSync(join(root, text.ref), "utf8")).toBe("code [code]");
  });

  it("refuses names and run ids that could escape its directory", () => {
    expect(() => new LocalEvidenceStore("/tmp", "../x")).toThrow(/unsafe run id/);
    const store = new LocalEvidenceStore(mkdtempSync(join(tmpdir(), "vedilo-evidence-")), "run_1");
    dirs.push(store.root);
    return expect(store.put("screenshot", "../../etc/passwd", "x")).rejects.toThrow(/unsafe evidence name/);
  });
});

describe("assignKeys", () => {
  it("keys nodes by structural path, role, label and index, ignoring wrappers and the page title", () => {
    const nodes = [
      { id: "root", role: "RootWebArea", name: "Title A" },
      { id: "main", parent: "root", role: "main", name: "" },
      { id: "wrap", parent: "main", role: "paragraph", name: "" },
      { id: "b1", parent: "wrap", role: "button", name: "Save" },
      { id: "b2", parent: "main", role: "button", name: "Save" },
    ];
    const first = assignKeys(nodes).keyFor;
    const retitled = assignKeys([{ ...nodes[0]!, name: "Title B" }, ...nodes.slice(1)]).keyFor;
    expect(retitled).toEqual(first);
    expect(first.get("b1")).not.toBe(first.get("b2"));
    // b1 keeps its key when the paragraph wrapper around it goes away
    const unwrapped = assignKeys([nodes[0]!, nodes[1]!, { ...nodes[3]!, parent: "main" }, nodes[4]!]).keyFor;
    expect(unwrapped.get("b1")).toBe(first.get("b1"));
    expect(assignKeys(nodes).treePathFor.get("b1")).toBe("main/button[save]");
  });
});
