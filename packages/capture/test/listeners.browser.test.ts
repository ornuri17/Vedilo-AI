// The listener facts (decision #198) on pages built here: each listener kind on the window, the
// document, the body and elements, draggable, elements the tree leaves out, shadow roots, frames and
// their windows, the 500-node cap and the draggable cap, and common page patterns that must list
// nothing they don't have.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ListenersFacts } from "@ally-ai/shared";
import { captureTree, readListeners } from "../src/index.ts";
import { MAX_LISTENER_NODES } from "../src/listeners.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const NONE = { devicemotion: 0, deviceorientation: 0, deviceorientationabsolute: 0 };
const NO_FRAMES = { frames: 0, read: 0, motion: NONE };
const EMPTY: ListenersFacts = { motion: NONE, frameMotion: NO_FRAMES, windowTypes: [], nodes: [], nodesNotRead: 0, nodesInFrames: 0 };

/** The page's listener facts and its tree, read once the page has run `waitMs`. */
async function read(body: string, waitMs = 0): Promise<{ facts: ListenersFacts; keyOf: (role: string, name: string) => string; parentOf: (key: string) => string | undefined }> {
  const { page, close } = await openHtml(browser, body);
  try {
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    const tree = await captureTree(page);
    const facts = await readListeners(page, tree);
    if (!facts) throw new Error("no listener facts");
    return { facts, keyOf: (role, name) => keyOf(tree.snapshot, role, name), parentOf: (key) => tree.snapshot.nodes[key]?.parent };
  } finally {
    await close();
  }
}

const listen = (selector: string, ...types: string[]) => `document.querySelectorAll(${JSON.stringify(selector)}).forEach((el) => { ${types.map((type) => `el.addEventListener("${type}", () => {});`).join(" ")} });`;

describe("readListeners", () => {
  // Plain listeners only: on a secure origin Chromium sends one empty motion event soon after the
  // first listener, which would use up a { once: true } one at a time this test can't know.
  it("counts the window's device motion and orientation listeners, and its gesture listeners", async () => {
    const { facts } = await read(`<p>Tilt to play</p><script>
      addEventListener("devicemotion", () => {}); addEventListener("devicemotion", () => {}, { capture: true });
      window.ondeviceorientation = () => {}; addEventListener("deviceorientationabsolute", () => {});
      addEventListener("touchstart", () => {}, { passive: true }); addEventListener("wheel", () => {}); addEventListener("click", () => {});
    </script>`);
    expect(facts.motion).toEqual({ devicemotion: 2, deviceorientation: 1, deviceorientationabsolute: 1 });
    expect(facts.windowTypes).toEqual(["touchstart", "wheel"]);
    expect(facts.nodes).toEqual([]);
    expect(facts.frameMotion).toEqual(NO_FRAMES);
  });

  it("gives all zeros and no node on a page with no listener", async () => {
    const { facts } = await read(`<main><h1>Hello</h1><button>Save</button><a href="/a">More</a><img src="/x.png" alt="x"></main>`);
    expect(facts).toEqual(EMPTY);
  });

  it("lists the document, the body and keyed elements in tree order, with their gesture types in a fixed order", async () => {
    const { facts, keyOf } = await read(`<main><button id="a">Pinch</button><button id="b">Swipe</button></main><script>
      ${listen("#b", "pointermove", "pointerdown", "click")} ${listen("#a", "gesturechange", "touchmove", "touchstart")}
      document.addEventListener("wheel", () => {}); document.body.addEventListener("pointerup", () => {});
    </script>`);
    expect(facts.nodes).toEqual([
      { target: "document", types: ["wheel"], draggable: false },
      { target: "body", types: ["pointerup"], draggable: false },
      { target: "element", key: keyOf("button", "Pinch"), role: "button", types: ["touchstart", "touchmove", "gesturechange"], draggable: false },
      { target: "element", key: keyOf("button", "Swipe"), role: "button", types: ["pointerdown", "pointermove"], draggable: false },
    ]);
  });

  it("marks draggable=\"true\" only, not the default draggability of links and images", async () => {
    const { facts, keyOf } = await read(`<main><a href="/a">Link</a><img src="/x.png" alt="Photo" width="20" height="20"><button draggable="TRUE">Card</button><button draggable="false">Fixed</button></main>`);
    expect(facts.nodes).toEqual([{ target: "element", key: keyOf("button", "Card"), role: "button", types: [], draggable: true }]);
  });

  it("keeps an element the tree leaves out, near its first child in the tree (the paragraph) or else its nearest ancestor", async () => {
    const { facts, keyOf, parentOf } = await read(`<main><section aria-label="Gallery"><div id="slides"><p>Slide one</p></div><div id="empty" style="width: 50px; height: 50px"></div></section></main><script>
      ${listen("#slides", "touchstart", "touchmove")} ${listen("#empty", "dragover", "drop")}
    </script>`);
    expect(facts.nodes).toEqual([
      { target: "element", near: keyOf("region", "Gallery"), types: ["dragover", "drop"], draggable: false },
      { target: "element", near: parentOf(keyOf("StaticText", "Slide one")), types: ["touchstart", "touchmove"], draggable: false },
    ]);
  });

  it("reads open and closed shadow roots, and counts a frame's nodes without reading them", async () => {
    const { facts, keyOf } = await read(`<main><x-open></x-open><x-closed></x-closed><iframe srcdoc="<button id=b>In frame</button><script>document.getElementById('b').addEventListener('touchstart', () => {})</script>"></iframe></main><script>
      customElements.define("x-open", class extends HTMLElement { constructor() { super(); const root = this.attachShadow({ mode: "open" }); root.innerHTML = '<button draggable="true">Open</button>'; } });
      customElements.define("x-closed", class extends HTMLElement { constructor() { super(); const root = this.attachShadow({ mode: "closed" }); root.innerHTML = "<button>Closed</button>"; root.querySelector("button").addEventListener("dragstart", () => {}); } });
    </script>`, 300);
    expect(facts.nodes).toEqual([
      { target: "element", key: keyOf("button", "Open"), role: "button", types: [], draggable: true },
      { target: "element", key: keyOf("button", "Closed"), role: "button", types: ["dragstart"], draggable: false },
    ]);
    expect(facts.nodesInFrames).toBe(1);
    expect(facts.nodesNotRead).toBe(0);
    expect(facts.frameMotion).toEqual({ frames: 1, read: 1, motion: NONE });
  });

  it("sums the motion listeners of every frame's window, nested ones too, and not the top window's", async () => {
    const inner = `<script>addEventListener('deviceorientation', () => {})</script>`;
    const { facts } = await read(`<main><iframe srcdoc="<iframe srcdoc=&quot;${inner}&quot;></iframe><script>addEventListener('devicemotion', () => {}); addEventListener('devicemotion', () => {})</script>"></iframe><iframe srcdoc="<p>Ad</p>"></iframe></main><script>addEventListener("deviceorientationabsolute", () => {});</script>`, 300);
    expect(facts.motion).toEqual({ ...NONE, deviceorientationabsolute: 1 });
    expect(facts.frameMotion).toEqual({ frames: 3, read: 3, motion: { devicemotion: 2, deviceorientation: 1, deviceorientationabsolute: 0 } });
  });

  it(`keeps at most ${MAX_LISTENER_NODES} nodes in tree order and counts the rest, over thousands of elements`, async () => {
    const items = Array.from({ length: 3000 }, (_, index) => `<li><button>Item ${index}</button></li>`).join("");
    const { facts, keyOf } = await read(`<main><ul>${items}</ul></main><script>
      document.querySelectorAll("button").forEach((el, index) => { el.addEventListener("click", () => {}); if (index < 600) el.addEventListener("pointerdown", () => {}); });
    </script>`);
    expect(facts.nodes).toHaveLength(MAX_LISTENER_NODES);
    expect(facts.nodesNotRead).toBe(100);
    expect(facts.nodes[0]!.key).toBe(keyOf("button", "Item 0"));
    expect(facts.nodes.at(-1)!.key).toBe(keyOf("button", `Item ${MAX_LISTENER_NODES - 1}`));
  });

  // Past the 1,000 draggable elements the page lists, each one is still kept or counted: the plain ones,
  // and those with listeners, which are kept as draggable once asked.
  it.each([
    ["1,200 draggable buttons", 1200, 0, 0, 700],
    ["1,200 draggable buttons, 50 past the cap with listeners, and 100 plain buttons with listeners", 1200, 50, 100, 800],
    ["3,000 draggable buttons", 3000, 0, 0, 2500],
  ])("counts every draggable element past the cap: %s", async (_, draggable, draggableListened, plainListened, notRead) => {
    const buttons = Array.from({ length: draggable }, (_, index) => `<button draggable="true">D${index}</button>`).join("") + Array.from({ length: plainListened }, (_, index) => `<button class="plain">P${index}</button>`).join("");
    const { facts } = await read(`<main>${buttons}</main><script>
      const dragged = document.querySelectorAll("[draggable]");
      for (let index = 1100; index < 1100 + ${draggableListened}; index += 1) dragged[index].addEventListener("pointerdown", () => {});
      document.querySelectorAll(".plain").forEach((el) => el.addEventListener("pointerdown", () => {}));
    </script>`);
    expect(facts.nodes).toHaveLength(MAX_LISTENER_NODES);
    expect(facts.nodes.every((node) => node.draggable)).toBe(true);
    expect(facts.nodesNotRead).toBe(notRead);
    expect(facts.nodes.length + facts.nodesNotRead).toBe(draggable + plainListened);
  });

  // Common page patterns: none of them has a gesture, drag or motion listener, so nothing is listed.
  it.each([
    ["a cookie banner shown after load", `<main><p>Text</p></main><script>setTimeout(() => { const d = document.createElement("div"); d.setAttribute("role", "dialog"); d.setAttribute("aria-label", "Cookies"); d.innerHTML = "<button>Accept</button>"; d.querySelector("button").addEventListener("click", () => d.remove()); document.body.append(d); }, 50);</script>`],
    ["a countdown timer", `<main><p id="t">10</p></main><script>let n = 10; setInterval(() => (document.getElementById("t").textContent = String(--n)), 30);</script>`],
    ["a menu that opens on hover after a delay", `<nav><button id="m" aria-expanded="false">Menu</button><ul id="l" hidden><li><a href="/x">X</a></li></ul></nav><script>document.getElementById("m").addEventListener("mouseenter", () => setTimeout(() => (document.getElementById("l").hidden = false), 50)); document.getElementById("m").addEventListener("focus", () => {});</script>`],
    ["a tooltip on focus", `<main><button aria-describedby="tip">Help</button><span id="tip" role="tooltip" hidden>Tip</span></main><script>document.querySelector("button").addEventListener("mouseover", () => {}); document.querySelector("button").addEventListener("keydown", () => {});</script>`],
    ["a scroll box", `<main><div tabindex="0" style="height: 60px; overflow: auto">${"<p>Line</p>".repeat(30)}</div></main><script>document.querySelector("div").addEventListener("scroll", () => {}, { passive: true });</script>`],
    ["hidden and 0 px items", `<main><button hidden>Hidden</button><button style="width: 0; height: 0; padding: 0; border: 0">Zero</button><div style="display: none"><button>None</button></div></main><script>document.querySelectorAll("button").forEach((el) => el.addEventListener("click", () => {}));</script>`],
    ["thousands of click listeners", `<main>${Array.from({ length: 2000 }, (_, index) => `<button>B${index}</button>`).join("")}</main><script>document.querySelectorAll("button").forEach((el) => el.addEventListener("click", () => {}));</script>`],
  ])("lists nothing on %s", async (_, body) => {
    const { facts } = await read(body, 200);
    expect(facts).toEqual(EMPTY);
  });

  it("reads a draggable list built after load, and gives the same facts on a second read", async () => {
    const { page, close } = await openHtml(browser, `<main><ul id="list"></ul></main><script>
      setTimeout(() => { for (const name of ["One", "Two", "Three"]) { const li = document.createElement("li"); li.draggable = true; li.innerHTML = "<span>" + name + "</span>"; li.addEventListener("dragstart", () => {}); document.getElementById("list").append(li); } }, 50);
    </script>`);
    try {
      await page.waitForTimeout(200);
      const tree = await captureTree(page);
      const first = await readListeners(page, tree);
      expect(first!.nodes.map((node) => [node.role, node.types, node.draggable])).toEqual([["listitem", ["dragstart"], true], ["listitem", ["dragstart"], true], ["listitem", ["dragstart"], true]]);
      expect(JSON.stringify(await readListeners(page, tree))).toBe(JSON.stringify(first));
    } finally {
      await close();
    }
  });
});
