// Keyboard traversal through a frame (card #169, decision #169). While focus is
// inside a frame, the top document's focused element is the frame element. The focus-style and
// obscured probes measure that element in the top document, not the control that has focus
// inside the frame, so the traversal must not record them for it.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyboardTraversal } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const FRAMED_FORM = `<a href="#a">Before</a><iframe title="Form" srcdoc='<style>:focus{outline:3px solid blue}</style><label for=n>Name</label><input id=n><label for=e>Email</label><input id=e>'></iframe><a href="#b">After</a>`;

describe("keyboard traversal through a frame", () => {
  it("records no focus-style or obscured probe for the frame element while focus is inside the frame", async () => {
    const { page, close } = await openHtml(browser, FRAMED_FORM);
    await page.frameLocator("iframe").locator("#e").waitFor();
    const result = await keyboardTraversal(page);
    const { nodes } = result.tree.snapshot;
    const frameKeys = Object.values(nodes).filter((entry) => entry.role === "Iframe").map((entry) => entry.key);
    expect(frameKeys).toHaveLength(1);
    const frameKey = frameKeys[0]!;

    expect(result.focusStyles.filter((probe) => probe.key === frameKey)).toEqual([]);
    expect(result.obscured.filter((probe) => probe.key === frameKey)).toEqual([]);

    // The frame is one stop in the sequence, however many Tabs it takes to pass through it.
    const names = result.sequence.stops.map((stop) => nodes[stop.key]!.role === "Iframe" ? "Iframe" : nodes[stop.key]!.name);
    expect(names).toEqual(["Before", "Iframe", "After"]);
    expect(result.sequence.cycled).toBe(true);

    // The links around the frame are still probed, and their outlines are seen.
    const probed = result.focusStyles.map((probe) => nodes[probe.key]!.name);
    expect(probed).toEqual(["Before", "After"]);
    expect(result.obscured.map((probe) => nodes[probe.key]!.name)).toEqual(["Before", "After"]);
    expect(result.focusStyles.every((probe) => probe.styleChanged || probe.screenshotChanged)).toBe(true);
    await close();
  });

  it("counts a page that starts with a frame as one stop, not as a cycle back to its first stop", async () => {
    const { page, close } = await openHtml(browser, FRAMED_FORM.replace(`<a href="#a">Before</a>`, ""));
    await page.frameLocator("iframe").locator("#e").waitFor();
    const result = await keyboardTraversal(page);
    const { nodes } = result.tree.snapshot;
    const names = result.sequence.stops.map((stop) => nodes[stop.key]!.role === "Iframe" ? "Iframe" : nodes[stop.key]!.name);
    expect(names).toEqual(["Iframe", "After"]);
    expect(result.focusStyles.map((probe) => nodes[probe.key]!.name)).toEqual(["After"]);
    await close();
  });
});
