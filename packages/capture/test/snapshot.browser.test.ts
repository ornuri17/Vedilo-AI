import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChromeTreeProvider, captureStep, captureTree, diffSnapshots } from "../src/index.ts";
import { keyOf, launch, node, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const FORM = `
  <main>
    <h1>Sign up</h1>
    <form aria-label="Sign up">
      <label for="a">Given name</label><input id="a" autocomplete="given-name" required>
      <input id="b" placeholder="Nickname">
      <input id="c" aria-label="Phone" type="tel" autocomplete="tel">
      <span id="d-label">Company</span><input id="d" aria-labelledby="d-label">
      <input id="e" type="checkbox">
      <input id="f" type="email" aria-invalid="true" aria-describedby="f-err" aria-label="Email"><p id="f-err">Enter an email address.</p>
      <input id="g" type="password" aria-label="Password">
      <button type="submit" disabled>Send</button>
      <div class="fake" style="cursor:pointer" onclick="void 0">Continue</div>
    </form>
    <div role="status" id="status"></div>
    <div style="position:fixed;bottom:0;left:0;right:0;height:40px" id="bar">Notice</div>
  </main>`;

describe("ChromeTreeProvider snapshots", () => {
  it("records roles, names and where each name came from", async () => {
    const { page, close } = await openHtml(browser, FORM);
    const snapshot = await new ChromeTreeProvider().snapshot(page);
    expect(node(snapshot, "textbox", "Given name").nameSource).toBe("label");
    expect(node(snapshot, "textbox", "Nickname").nameSource).toBe("placeholder");
    expect(node(snapshot, "textbox", "Phone").nameSource).toBe("aria-label");
    expect(node(snapshot, "textbox", "Company").nameSource).toBe("labelledby");
    expect(node(snapshot, "button", "Send").nameSource).toBe("contents");
    const checkbox = Object.values(snapshot.nodes).find((entry) => entry.role === "checkbox")!;
    expect([checkbox.name, checkbox.nameSource, checkbox.text]).toEqual(["", "none", ""]);
    await close();
  });

  it("records states, relations and live regions", async () => {
    const { page, close } = await openHtml(browser, FORM);
    const { snapshot } = await captureTree(page);
    expect(node(snapshot, "textbox", "Given name").states).toMatchObject({ required: true, focusable: true });
    const email = node(snapshot, "textbox", "Email");
    expect(email.states.invalid).toBe(true);
    expect(email.description).toBe("Enter an email address.");
    const errorParagraph = Object.values(snapshot.nodes).find((entry) => entry.role === "paragraph")!;
    expect(email.relations.describedBy).toEqual([{ key: errorParagraph.key, text: "Enter an email address." }]);
    expect(node(snapshot, "button", "Send").states.disabled).toBe(true);
    const status = Object.values(snapshot.nodes).find((entry) => entry.role === "status")!;
    expect(status.live).toMatchObject({ politeness: "polite" });
    await close();
  });

  it("records allow-listed DOM facts, pointer handlers, overlays and the text of unnamed controls", async () => {
    const { page, close } = await openHtml(browser, FORM);
    const { snapshot } = await captureTree(page);
    expect(node(snapshot, "textbox", "Given name").dom).toMatchObject({ tag: "input", attributes: { id: "a", autocomplete: "given-name" } });
    expect(node(snapshot, "textbox", "Password").dom?.attributes.type).toBe("password");
    const fake = node(snapshot, "generic", "Continue");
    expect(fake.text).toBe("Continue");
    expect(fake.dom).toMatchObject({ tag: "div", pointerCursor: true, clickSignals: ["own-listener"] });
    const bar = Object.values(snapshot.nodes).find((entry) => entry.dom?.attributes.id === "bar")!;
    expect(bar.dom?.fixedOrSticky).toBe(true);
    expect(node(snapshot, "textbox", "Given name").bounds?.width).toBeGreaterThan(0);
    await close();
  });

  it("drops ignored and inline text box nodes and keeps a readable tree path", async () => {
    const { page, close } = await openHtml(browser, FORM);
    const { snapshot } = await captureTree(page);
    expect(Object.values(snapshot.nodes).some((entry) => entry.role === "InlineTextBox" || entry.role === "none")).toBe(false);
    expect(node(snapshot, "textbox", "Given name").treePath).toBe("main/form[sign up]/textbox[given name]");
    expect(snapshot.nodes[snapshot.rootKey]!.role).toBe("RootWebArea");
    expect(snapshot.order[0]).toBe(snapshot.rootKey);
    await close();
  });

  it("reports focus on the document as the root, and on an element as that element", async () => {
    const { page, close } = await openHtml(browser, FORM);
    const first = await captureTree(page);
    expect(first.snapshot.focusedKey).toBe(first.snapshot.rootKey);
    await page.keyboard.press("Tab");
    const second = await captureTree(page);
    expect(second.snapshot.focusedKey).toBe(keyOf(second.snapshot, "textbox", "Given name"));
    await close();
  });
});

describe("delegated click handling", () => {
  // React 17+ attaches one listener to its root container and keeps each element's handlers on the
  // element under __reactProps$<id>; React 16 used __reactEventHandlers$<id>. Solid attaches one
  // listener to the document and keeps handlers on the element as $$click and similar.
  const DELEGATED = `
    <div id="root"><main>
      <div id="react17">Save (React 17+)</div>
      <div id="react16">Save (React 16)</div>
      <div id="solid">Save (Solid)</div>
      <div id="plain">Just text</div>
      <div id="handmade">Save (hand-written delegation)</div>
    </main></div>
    <script>
      const root = document.getElementById("root");
      document.getElementById("react17")["__reactProps$abc123"] = { onClick: () => {}, children: "Save" };
      document.getElementById("react16")["__reactEventHandlers$def456"] = { onMouseDown: () => {} };
      document.getElementById("plain")["__reactProps$abc123"] = { children: "Just text" };
      document.getElementById("solid").$$click = () => {};
      root.addEventListener("click", (event) => {
        for (let node = event.target; node && node !== root; node = node.parentNode) {
          const props = node["__reactProps$abc123"];
          if (props && props.onClick) props.onClick(event);
        }
      });
      document.addEventListener("click", (event) => { if (event.target.id === "handmade") void 0; });
    </script>`;

  it("records React- and Solid-delegated handlers as click signals and keeps those elements", async () => {
    const { page, close } = await openHtml(browser, DELEGATED);
    const { snapshot } = await captureTree(page);
    const byId = (id: string) => Object.values(snapshot.nodes).find((entry) => entry.dom?.attributes.id === id);
    expect(byId("react17")?.dom?.clickSignals).toEqual(["react-delegated"]);
    expect(byId("react16")?.dom?.clickSignals).toEqual(["react-delegated"]);
    expect(byId("solid")?.dom?.clickSignals).toEqual(["solid-delegated"]);
    expect(byId("react17")).toMatchObject({ role: "generic", name: "", text: "Save (React 17+)" });
    await close();
  });

  it("records Svelte 5 delegated handlers, stored as a function or as an array headed by one", async () => {
    // Svelte 5 compiles delegated events to element.__click (and __mousedown and so on), holding the
    // handler or [handler, ...args], and runs them from one listener on the root.
    const { page, close } = await openHtml(browser, `
      <main><div id="fn">Save (function)</div><div id="arr">Save (array)</div><div id="junk">Not a handler</div></main>
      <script>
        document.getElementById("fn").__click = () => {};
        document.getElementById("arr").__click = [(event, id) => {}, 42];
        document.getElementById("junk").__click = "not a function";
      </script>`);
    const { snapshot } = await captureTree(page);
    const byId = (id: string) => Object.values(snapshot.nodes).find((entry) => entry.dom?.attributes.id === id);
    expect(byId("fn")?.dom?.clickSignals).toEqual(["svelte-delegated"]);
    expect(byId("arr")?.dom?.clickSignals).toEqual(["svelte-delegated"]);
    expect(byId("junk")).toBeUndefined();
    await close();
  });

  it("prunes an element whose framework props hold no handler, and can't see hand-written delegation", async () => {
    const { page, close } = await openHtml(browser, DELEGATED);
    const { snapshot } = await captureTree(page);
    const ids = Object.values(snapshot.nodes).map((entry) => entry.dom?.attributes.id);
    expect(ids).not.toContain("plain");
    // A document listener that keeps no per-element state can't be attributed to an element
    // statically; this is a recorded limitation (decision 0005).
    expect(ids).not.toContain("handmade");
    await close();
  });
});

describe("semantic keys", () => {
  const RERENDER = `
    <main><form aria-label="Account" id="form"></form><div role="alert" id="alert"></div></main>
    <script>
      let errors = false;
      function render() {
        const form = document.getElementById("form");
        form.innerHTML =
          '<div class="row"><label for="n">Name</label><input id="n" ' + (errors ? 'aria-invalid="true" aria-describedby="n-e"' : '') + '>' +
          (errors ? '<p id="n-e">Enter a name.</p>' : '') + '</div>' +
          '<div class="row"><label for="m">Email</label><input id="m"></div>' +
          '<button type="submit">Save</button><button type="button">Save</button>';
      }
      render();
      document.getElementById("form").addEventListener("submit", (event) => {
        event.preventDefault();
        errors = true;
        render();
        document.getElementById("alert").textContent = "1 problem";
      });
    </script>`;

  it("survive a full re-render: unchanged nodes keep their keys and the diff shows only real changes", async () => {
    const { page, close } = await openHtml(browser, RERENDER);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const step = await captureStep(page, () => page.keyboard.press("Enter"));
    const before = step.before.snapshot;
    const after = step.after.snapshot;
    for (const [role, name] of [["textbox", "Name"], ["textbox", "Email"], ["form", "Account"]] as const) {
      expect(keyOf(after, role, name)).toBe(keyOf(before, role, name));
    }
    expect(step.diff.removed).toEqual([]);
    const added = step.diff.added.map((key) => after.nodes[key]!);
    expect(added.map((entry) => entry.role).sort()).toEqual(["StaticText", "StaticText", "paragraph"]);
    const nameField = keyOf(after, "textbox", "Name");
    expect(step.diff.changed.find((entry) => entry.key === nameField)?.fields).toEqual(
      expect.arrayContaining(["description", "states.invalid", "relations.describedBy"]),
    );
    expect(step.diff.liveRegionChanges.map((change) => change.text)).toEqual(["1 problem"]);
    expect(step.settle.signal).not.toBeNull();
    await close();
  });

  it("tell same-named siblings apart by position, and change when a name changes", async () => {
    const { page, close } = await openHtml(browser, RERENDER);
    const { snapshot } = await captureTree(page);
    const saves = Object.values(snapshot.nodes).filter((entry) => entry.role === "button" && entry.name === "Save");
    expect(new Set(saves.map((entry) => entry.key)).size).toBe(2);
    await page.evaluate(() => (document.querySelector("label[for=m]")!.textContent = "Work email"));
    const renamed = await captureTree(page);
    expect(Object.values(renamed.snapshot.nodes).some((entry) => entry.key === keyOf(snapshot, "textbox", "Email"))).toBe(false);
    expect(keyOf(renamed.snapshot, "textbox", "Name")).toBe(keyOf(snapshot, "textbox", "Name"));
    await close();
  });

  it("don't change when a sibling is inserted before a node", async () => {
    const { page, close } = await openHtml(browser, `<main><p>Intro</p><button>Go</button></main>`);
    const before = await captureTree(page);
    await page.evaluate(() => document.querySelector("main")!.insertAdjacentHTML("afterbegin", "<p>New notice</p><div><span>wrapped</span></div>"));
    const after = await captureTree(page);
    expect(keyOf(after.snapshot, "button", "Go")).toBe(keyOf(before.snapshot, "button", "Go"));
    const diff = diffSnapshots(before.snapshot, after.snapshot);
    expect(diff.removed).toEqual([]);
    await close();
  });
});
