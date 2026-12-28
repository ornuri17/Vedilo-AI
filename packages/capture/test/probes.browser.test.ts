import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  captureStep,
  captureTree,
  fieldStates,
  fieldStyleProbes,
  focusByKeyboard,
  keyboardTraversal,
  pasteProbe,
  pointerProbe,
  summaryLinkProbe,
  trapProbe,
} from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

describe("keyboard traversal", () => {
  it("records the tab sequence in order, including positive tabindex jumping ahead, and detects the cycle", async () => {
    const { page, close } = await openHtml(browser, `
      <main><button>One</button><button>Two</button></main>
      <footer><a href="#x" tabindex="1">Early</a></footer>`);
    const result = await keyboardTraversal(page);
    const names = result.sequence.stops.map((stop) => result.tree.snapshot.nodes[stop.key]!.name);
    expect(names).toEqual(["Early", "One", "Two"]);
    expect(result.sequence.cycled).toBe(true);
    expect(result.sequence.stops.every((stop) => stop.bounds !== undefined)).toBe(true);
    await close();
  });

  it("sees a focus indicator when one exists, and none when outline is removed without replacement", async () => {
    const { page, close } = await openHtml(browser, `
      <style>
        #plain:focus { outline: none; }
        #ring:focus { outline: none; }
        #ring:focus-visible { box-shadow: 0 0 0 3px rgb(0, 80, 200); }
        button { border: 1px solid #333; background: #fff; padding: 8px; }
      </style>
      <main><button id="default">Default</button><button id="plain">Plain</button><button id="ring">Ring</button></main>`);
    const result = await keyboardTraversal(page);
    const byName = (name: string) => result.focusStyles.find((probe) => result.tree.snapshot.nodes[probe.key]!.name === name)!;
    expect(byName("Default")).toMatchObject({ styleChanged: true, screenshotChanged: true });
    expect(byName("Plain")).toMatchObject({ styleChanged: false, screenshotChanged: false });
    expect(byName("Ring")).toMatchObject({ styleChanged: true, screenshotChanged: true });
    await close();
  });

  it("compares focused and unfocused shots at the same scroll when moving focus on scrolls the page", async () => {
    const { page, close } = await openHtml(browser, `
      <style>button { border: 1px solid #333; background: #fff; padding: 8px; } #plain:focus { outline: none; }</style>
      <main><button id="default">Default</button><button id="plain">Plain</button></main>
      <footer style="margin-top: 2400px"><a href="#far">Far</a></footer>`, { width: 800, height: 600 });
    const result = await keyboardTraversal(page);
    const byName = (name: string) => result.focusStyles.find((probe) => result.tree.snapshot.nodes[probe.key]!.name === name)!;
    // Tab from Plain to Far scrolls the page; Plain's unfocused shot is still taken at Plain's scroll.
    expect(byName("Default")).toMatchObject({ styleChanged: true, screenshotChanged: true });
    expect(byName("Plain")).toMatchObject({ styleChanged: false, screenshotChanged: false });
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await close();
  });

  it("measures whether a fixed overlay fully covers each focused control", async () => {
    const { page, close } = await openHtml(browser, `
      <style>body { margin: 0; } main { padding-top: 20px; } #banner { position: fixed; left: 0; right: 0; bottom: 0; height: 120px; background: #222; }</style>
      <main>
        <button style="position: absolute; top: 20px">Visible</button>
        <button style="position: absolute; top: 560px">Partly</button>
        <button style="position: absolute; top: 620px">Covered</button>
      </main>
      <div id="banner"><p>Cookies</p></div>`, { width: 800, height: 700 });
    const result = await keyboardTraversal(page);
    const byName = (name: string) => result.obscured.find((probe) => result.tree.snapshot.nodes[probe.key]!.name === name)!;
    expect(byName("Visible")).toMatchObject({ fullyCovered: false, coveredPoints: 0 });
    expect(byName("Covered").fullyCovered).toBe(true);
    expect(byName("Covered").coveredBy).toHaveLength(1);
    expect(byName("Partly").fullyCovered).toBe(false);
    await close();
  });
});

describe("obscured focus opacity", () => {
  it("calls a translucent cover not opaque, and a solid one opaque", async () => {
    const page = (background: string) => `
      <style>body { margin: 0; } #bar { position: fixed; left: 0; right: 0; bottom: 0; height: 200px; background: ${background}; }</style>
      <main><button style="position: absolute; top: 560px">Covered</button></main>
      <div id="bar"></div>`;
    for (const [background, opaque] of [["rgb(20, 20, 20)", true], ["rgba(20, 20, 20, 0.5)", false]] as const) {
      const { page: tab, close } = await openHtml(browser, page(background), { width: 800, height: 700 });
      const result = await keyboardTraversal(tab);
      expect(result.obscured[0]).toMatchObject({ fullyCovered: true, opaque });
      await close();
    }
  });
});

describe("field state probe", () => {
  it("records each field's appearance, focus and validity around a step, never its value", async () => {
    const { page, close } = await openHtml(browser, `
      <style>input { border: 1px solid rgb(120, 120, 120); } input.bad { border-color: rgb(200, 0, 0); }</style>
      <form novalidate aria-label="Form">
        <label for="a">Name</label><input id="a" required>
        <label for="b">Email</label><input id="b" type="email" value="not-an-email">
        <button>Send</button>
      </form>
      <script>
        document.querySelector("form").addEventListener("submit", (event) => {
          event.preventDefault();
          document.getElementById("a").classList.add("bad");
        });
      </script>`);
    const before = await captureTree(page);
    const keys = Object.values(before.snapshot.nodes).filter((node) => node.role === "textbox").map((node) => node.key);
    const statesBefore = await fieldStates(page, before, keys);
    expect(await focusByKeyboard(page, Object.values(before.snapshot.nodes).find((node) => node.role === "button")!.key, before)).toMatchObject({ reached: true });
    const step = await captureStep(page, () => page.keyboard.press("Enter"));
    const probes = fieldStyleProbes(statesBefore, await fieldStates(page, step.after, keys));
    const byName = (name: string) => probes.find((probe) => step.after.snapshot.nodes[probe.key]!.name === name)!;
    expect(byName("Name")).toMatchObject({ focusedBefore: false, focusedAfter: false, validAfter: false, requiredEmptyAfter: true });
    expect(byName("Name").after.borderColor).toBe("rgb(200, 0, 0)");
    expect(byName("Email")).toMatchObject({ validAfter: false, requiredEmptyAfter: false });
    expect(JSON.stringify(probes)).not.toContain("not-an-email");
    await close();
  });
});

describe("summary link probe", () => {
  it("reports whether activating a summary link puts focus on the field it points at", async () => {
    const { page, close } = await openHtml(browser, `
      <main>
        <ul><li><a href="#name" id="good">Enter your name</a></li><li><a href="#other" id="bad">Enter your email</a></li></ul>
        <label for="name">Name</label><input id="name"><label for="email">Email</label><input id="email"><p id="other">Elsewhere</p>
      </main>
      <script>
        document.getElementById("good").addEventListener("click", (event) => { event.preventDefault(); document.getElementById("name").focus(); });
      </script>`);
    const tree = await captureTree(page);
    const key = (role: string, name: string) => Object.values(tree.snapshot.nodes).find((node) => node.role === role && node.name === name)!.key;
    expect(await summaryLinkProbe(page, tree, key("link", "Enter your name"), key("textbox", "Name"))).toMatchObject({ reached: true, focusedTarget: true });
    expect(await summaryLinkProbe(page, tree, key("link", "Enter your email"), key("textbox", "Email"))).toMatchObject({ reached: true, focusedTarget: false });
    await close();
  });
});

describe("focus by keyboard", () => {
  it("reaches a focusable target with Tab and reports a non-focusable one as unreachable", async () => {
    const { page, close } = await openHtml(browser, `<main><button>A</button><button>B</button><div style="cursor:pointer" onclick="void 0">C</div></main>`);
    const tree = await captureTree(page);
    const reached = await focusByKeyboard(page, keyOf(tree.snapshot, "button", "B"), tree);
    expect(reached).toMatchObject({ reached: true, presses: 2 });
    expect((await focusByKeyboard(page, keyOf(tree.snapshot, "generic", "C"), tree)).reached).toBe(false);
    await close();
  });
});

describe("trap probe", () => {
  const DIALOG = (trapping: boolean) => `
    <main><button id="open">Open</button></main>
    <div role="dialog" aria-label="Notice" id="dialog" tabindex="-1" hidden>
      <p>Read this.</p>
      ${trapping ? '<span id="close">Close</span>' : '<button id="close">Close</button>'}
    </div>
    <script>
      const dialog = document.getElementById("dialog");
      document.getElementById("open").addEventListener("click", () => { dialog.hidden = false; dialog.focus(); });
      dialog.addEventListener("keydown", (event) => {
        ${trapping ? 'if (event.key === "Tab") event.preventDefault();' : 'if (event.key === "Escape") { dialog.hidden = true; document.getElementById("open").focus(); }'}
      });
    </script>`;

  async function openDialog(trapping: boolean) {
    const opened = await openHtml(browser, DIALOG(trapping));
    await opened.page.keyboard.press("Tab");
    await opened.page.keyboard.press("Enter");
    return { ...opened, tree: await captureTree(opened.page) };
  }

  it("finds no way out of a dialog that swallows Tab, ignores Escape and has no focusable close control", async () => {
    const { page, close, tree } = await openDialog(true);
    const result = await trapProbe(page, tree, keyOf(tree.snapshot, "dialog", "Notice"), { limit: 4 });
    expect(result).toMatchObject({ escaped: false, controlsTried: [] });
    expect(result.trail).toHaveLength(9);
    await close();
  });

  it("escapes a dialog that a standard key leaves", async () => {
    const { page, close, tree } = await openDialog(false);
    const result = await trapProbe(page, tree, keyOf(tree.snapshot, "dialog", "Notice"), { limit: 4 });
    expect(result.escaped).toBe(true);
    await close();
  });
});

describe("paste probe", () => {
  it("tells a field that accepts paste from one that blocks it", async () => {
    const { page, close } = await openHtml(browser, `
      <main><input aria-label="Open" id="open"><input aria-label="Blocked" id="blocked" type="password"></main>
      <script>document.getElementById("blocked").addEventListener("paste", (event) => event.preventDefault());</script>`);
    const tree = await captureTree(page);
    expect(await pasteProbe(page, tree, keyOf(tree.snapshot, "textbox", "Open"))).toMatchObject({ clipboardAvailable: true, reached: true, pasted: true });
    expect(await pasteProbe(page, tree, keyOf(tree.snapshot, "textbox", "Blocked"))).toMatchObject({ clipboardAvailable: true, reached: true, pasted: false });
    await close();
  });

  it("says it didn't reach a field Tab can't focus, and pastes nothing", async () => {
    const { page, close } = await openHtml(browser, `<main><input aria-label="Hidden" type="password" tabindex="-1"></main>`);
    const tree = await captureTree(page);
    expect(await pasteProbe(page, tree, keyOf(tree.snapshot, "textbox", "Hidden"))).toMatchObject({ clipboardAvailable: true, reached: false, pasted: false });
    await close();
  });
});

describe("pointer probe", () => {
  it("reports whether a real click changed the page", async () => {
    const { page, close } = await openHtml(browser, `
      <main>
        <div style="cursor:pointer" id="go">Go</div>
        <div style="cursor:pointer" id="idle" onclick="void 0">Idle</div>
        <p id="out"></p>
      </main>
      <script>document.getElementById("go").addEventListener("click", () => (document.getElementById("out").textContent = "Went"));</script>`);
    const tree = await captureTree(page);
    const go = await pointerProbe(page, tree, keyOf(tree.snapshot, "generic", "Go"));
    expect(go.stateChanged).toBe(true);
    expect(go.diff.added.map((key) => go.after.snapshot.nodes[key]!.name)).toContain("Went");
    const idle = await pointerProbe(page, go.after, keyOf(go.after.snapshot, "generic", "Idle"));
    expect(idle.stateChanged).toBe(false);
    await close();
  });
});
