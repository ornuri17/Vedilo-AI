// Keyboard traversal through a frame (card #169, decision #169). While focus is
// inside a frame, the top document's focused element is the frame element. The focus-style and
// obscured probes measure that element in the top document, not the control that has focus
// inside the frame, so the traversal must not record them for it.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyboardTraversal } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

const OTHER = "https://other-origin.test";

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

  it("presses no Tab again that went from inside a frame, also when it leaves the page for the browser's own UI", { timeout: 120_000 }, async () => {
    // A Tab pressed while focus is inside a frame goes to the frame's document, and one from the
    // frame's last element out to the browser's own UI leaves no trace in the top document: the
    // walk can't tell it from a key the page never got, so it must not press it again (decision
    // #223). Each walk takes as many Tabs as one that presses each Tab once (counted with that
    // check turned off), and goes all the way round.
    const inputs = "<input aria-label=One><input aria-label=Two>";
    const framed = (title: string) => `<iframe title="${title}" srcdoc="${inputs}"></iframe>`;
    const cases = [
      { page: "a link, then a frame", body: `<a href="#a">Before</a>${framed("Form")}`, stops: ["Before", "Iframe"], tabs: 4 },
      { page: "a frame alone", body: framed("Form"), stops: ["Iframe"], tabs: 3 },
      { page: "a link, then two frames", body: `<a href="#a">Before</a>${framed("One")}${framed("Two")}`, stops: ["Before", "Iframe", "Iframe"], tabs: 6 },
      { page: "a link, a frame and a link", body: `<a href="#a">Before</a>${framed("Form")}<a href="#b">After</a>`, stops: ["Before", "Iframe", "After"], tabs: 5 },
      { page: "a link, then a frame from another origin", body: `<a href="#a">Before</a><iframe title="Form" src="${OTHER}/form"></iframe>`, stops: ["Before", "Iframe"], tabs: 4 },
    ];
    for (const { page: name, body, stops, tabs } of cases) {
      const { page, close } = await openHtml(browser, body);
      try {
        await page.context().route(`${OTHER}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: inputs }));
        await page.reload();
        await Promise.all(page.frames().filter((frame) => frame !== page.mainFrame()).map((frame) => frame.locator("input").first().waitFor()));
        const press = page.keyboard.press.bind(page.keyboard);
        let pressed = 0;
        page.keyboard.press = async (key, options) => {
          if (key === "Tab") pressed++;
          await press(key, options);
        };
        const result = await keyboardTraversal(page);
        const { nodes } = result.tree.snapshot;
        const names = result.sequence.stops.map((stop) => nodes[stop.key]!.role === "Iframe" ? "Iframe" : nodes[stop.key]!.name);
        expect({ names, cycled: result.sequence.cycled, pressed }, name).toEqual({ names: stops, cycled: true, pressed: tabs });
      } finally {
        await close();
      }
    }
  });
});
