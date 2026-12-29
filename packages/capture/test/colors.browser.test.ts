// The colours part of the view-facts probe (decision #94) on pages built in the test: the colours it
// reads and composites, every case where it says the background is unknown, the text it leaves out
// because no one can see it, what draws a field's boundary, and that it changes nothing on the page.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ColorFacts, TextColorFacts } from "@ally-ai/shared";
import { captureTree, MAX_COLOR_TEXTS, readColors, readViewFacts } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** A 1x1 white GIF, built here. */
const IMAGE = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";

async function colorsOf(body: string): Promise<ColorFacts> {
  const { page, close } = await openHtml(browser, body);
  try {
    return await readColors(page);
  } finally {
    await close();
  }
}
const textOf = (colors: ColorFacts, text: string): TextColorFacts => {
  const matches = colors.texts.filter((entry) => entry.text === text);
  if (matches.length !== 1) throw new Error(`expected one text "${text}", found ${matches.length}`);
  return matches[0]!;
};
const rgb = (r: number, g: number, b: number) => ({ r, g, b, a: 1 });

describe("view-facts colours: text", () => {
  it("reads the colour, size and weight of text and the background behind it, keyed by its node", async () => {
    const { page, close } = await openHtml(browser, `<main style="background:#f4f6fa"><p style="color:#4b5567;font-size:14px">Hint text</p><h1 style="font-size:28px">Title</h1></main>`);
    try {
      const colors = await readColors(page);
      const tree = await captureTree(page);
      expect(textOf(colors, "Hint text")).toMatchObject({
        kind: "text", key: keyOf(tree.snapshot, "StaticText", "Hint text"), color: rgb(0x4b, 0x55, 0x67), painted: rgb(0x4b, 0x55, 0x67), background: rgb(0xf4, 0xf6, 0xfa),
        fontSizePx: 14, fontWeight: 400, opacity: 1, backgroundKnown: true, disabled: false,
      });
      expect(textOf(colors, "Title")).toMatchObject({ fontSizePx: 28, fontWeight: 700, background: rgb(0xf4, 0xf6, 0xfa) });
    } finally {
      await close();
    }
  });

  it("keys a label's text by its control, though the accessibility tree leaves the label's text out", async () => {
    const { page, close } = await openHtml(browser, `<input type="checkbox" id="terms"><label for="terms" style="color:#999">I agree to the terms</label>`);
    try {
      const colors = await readColors(page);
      const tree = await captureTree(page);
      expect(textOf(colors, "I agree to the terms").key).toBe(keyOf(tree.snapshot, "checkbox", "I agree to the terms"));
    } finally {
      await close();
    }
  });

  it("composites alpha backgrounds, alpha text and the opacity chain", async () => {
    const colors = await colorsOf(`
      <div style="background:rgba(0,0,255,0.5)"><p>Half blue</p></div>
      <p style="color:rgba(0,0,0,0.5)">Half black</p>
      <div style="opacity:0.5"><div style="opacity:0.5;background:#000;color:#fff"><p>Quarter</p></div></div>`);
    expect(textOf(colors, "Half blue")).toMatchObject({ background: rgb(127.5, 127.5, 255), painted: rgb(0, 0, 0), backgroundKnown: true });
    expect(textOf(colors, "Half black")).toMatchObject({ color: { r: 0, g: 0, b: 0, a: 1 / 2 }, painted: rgb(127.5, 127.5, 127.5), background: rgb(255, 255, 255) });
    // Black at 25 % over white is 191.25; the white text stays white.
    expect(textOf(colors, "Quarter")).toMatchObject({ opacity: 0.25, background: rgb(191.25, 191.25, 191.25), painted: rgb(255, 255, 255) });
  });

  it("reads a shown placeholder and a field's or select's shown text, and never a field's value", async () => {
    const colors = await colorsOf(`
      <label>Email <input placeholder="you@example.com" style="background:#fafafa"></label>
      <label>Name <input value="Sam Secret"></label>
      <select aria-label="Plan"><option>Free plan</option></select>
      <input type="submit" value="Sign up">`);
    const placeholder = colors.texts.find((entry) => entry.kind === "placeholder")!;
    expect(placeholder).toMatchObject({ text: "[email]", background: rgb(0xfa, 0xfa, 0xfa), backgroundKnown: true });
    expect(placeholder.color.r).toBe(placeholder.color.g);
    const values = colors.texts.filter((entry) => entry.kind === "value").map((entry) => entry.text);
    expect(values).toEqual(["", "Free plan", "Sign up"]);
    expect(JSON.stringify(colors)).not.toContain("Secret");
  });

  it("scrubs the text and cuts it to 80 characters", async () => {
    const colors = await colorsOf(`<p>Signed in as sam@example.com</p><p>${"long ".repeat(40)}</p>`);
    expect(colors.texts.map((entry) => entry.text)).toEqual(["Signed in as [email]", "long ".repeat(16).trim()]);
  });
});

describe("view-facts colours: unknown backgrounds", () => {
  const cases: [string, string, string[]][] = [
    ["a gradient", `<div style="background:linear-gradient(#fff,#000)"><p>Words</p></div>`, ["gradient"]],
    ["a background image", `<div style="background:#fff url(${IMAGE})"><p>Words</p></div>`, ["image"]],
    ["text over an image", `<div style="position:relative"><img src="${IMAGE}" style="display:block;width:300px;height:80px"><p style="position:absolute;top:10px;left:10px;margin:0">Words</p></div>`, ["overlap"]],
    ["a filter", `<div style="filter:invert(1)"><p>Words</p></div>`, ["filter"]],
    ["a backdrop filter", `<div style="backdrop-filter:blur(2px)"><p>Words</p></div>`, ["filter"]],
    ["a blend mode", `<p style="mix-blend-mode:difference">Words</p>`, ["blend-mode"]],
    ["a text shadow", `<p style="text-shadow:0 0 2px #000">Words</p>`, ["text-shadow"]],
    ["a text stroke", `<p style="-webkit-text-stroke:1px #000">Words</p>`, ["text-shadow"]],
    ["gradient-filled text", `<p style="background:linear-gradient(red,blue);-webkit-background-clip:text;background-clip:text;color:transparent">Words</p>`, ["gradient"]],
    ["a pseudo-element layer", `<style>.layer{position:relative}.layer::before{content:"";position:absolute;inset:0;z-index:-1;background:#000}</style><div class="layer"><p>Words</p></div>`, ["overlap"]],
    ["an overlay over it", `<p>Words</p><div style="position:absolute;top:0;left:0;width:400px;height:100px;background:rgba(0,0,0,0.4)"></div>`, ["overlap"]],
    ["text outside its coloured box", `<div style="position:relative;height:20px;background:#000"><p style="position:absolute;top:40px;margin:0;color:#fff">Words</p></div>`, ["overlap"]],
    ["SVG text", `<svg width="200" height="40"><text x="0" y="20">Words</text></svg>`, ["svg"]],
    // Read as 1:1 (a false failure): the shadow paints black under the white text.
    ["an inset box shadow", `<div style="box-shadow:inset 0 0 0 9999px #000"><p style="color:#fff">Words</p></div>`, ["shadow"]],
    // A striped table row as Bootstrap 5.3 paints it: really 4.20:1, read as 4.69:1 (a false pass) without the shadow.
    ["a row tint drawn as an inset shadow over an opaque cell", `<table><tr><td style="background:#fff;box-shadow:inset 0 0 0 9999px rgba(0,0,0,0.05);color:#6c757d">Words</td></tr></table>`, ["shadow"]],
    // 12 px text shown at 36 px is large text, though its computed size is 12 px.
    ["a scaling transform", `<p style="transform:scale(3);transform-origin:0 0;font-size:12px">Words</p>`, ["scaled"]],
    ["the scale property", `<p style="scale:2;transform-origin:0 0;font-size:12px">Words</p>`, ["scaled"]],
    ["zoom on an ancestor", `<div style="zoom:2"><p style="font-size:12px">Words</p></div>`, ["scaled"]],
  ];
  for (const [name, body, reasons] of cases) {
    it(`is unknown under ${name}`, async () => {
      const entry = textOf(await colorsOf(body), "Words");
      expect(entry.backgroundKnown).toBe(false);
      expect(entry.unknown).toEqual(reasons);
      expect(entry.painted).toBeUndefined();
      expect(entry.background).toBeUndefined();
    });
  }

  it("ignores what an opaque layer hides, and a field's no-repeat icon", async () => {
    const colors = await colorsOf(`
      <div style="background:linear-gradient(#fff,#000)"><div style="background:#fff"><p>Covered</p></div></div>
      <input placeholder="Search" style="background:#fff url(${IMAGE}) no-repeat right center">`);
    expect(textOf(colors, "Covered")).toMatchObject({ backgroundKnown: true, background: rgb(255, 255, 255) });
    expect(textOf(colors, "Search")).toMatchObject({ backgroundKnown: true });
  });

  it("ignores a transparent inset shadow, one an opaque layer hides, and a transform that only moves or turns", async () => {
    const colors = await colorsOf(`
      <table><tr><td style="background:#fff;box-shadow:inset 0 0 0 9999px rgba(0,0,0,0)">Resting row</td></tr></table>
      <div style="box-shadow:inset 0 0 0 9999px #000"><div style="background:#fff"><p>Hidden shadow</p></div></div>
      <p style="width:120px;margin:40px;transform:translateX(10px) rotate(5deg)">Moved</p>`);
    for (const text of ["Resting row", "Hidden shadow", "Moved"]) expect(textOf(colors, text)).toMatchObject({ backgroundKnown: true, background: rgb(255, 255, 255) });
  });
});

describe("view-facts colours: what isn't read", () => {
  it("counts text no one can see and leaves it out", async () => {
    const colors = await colorsOf(`
      <p>Shown</p>
      <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">Screen reader only</span>
      <p style="opacity:0">Faded out</p>
      <p style="visibility:hidden">Invisible</p>
      <p style="color:transparent">Transparent</p>
      <p style="position:absolute;left:-9999px">Off the page</p>
      <p hidden>Hidden</p>`);
    expect(colors.texts.map((entry) => entry.text)).toEqual(["Shown"]);
    expect(colors.hiddenTexts).toBe(6);
  });

  it("only counts the visible texts past the cap, fields included", async () => {
    const colors = await colorsOf(`${"<p>Row</p>".repeat(MAX_COLOR_TEXTS + 3)}<p style="opacity:0">Faded</p><input placeholder="Email">`);
    expect(colors.texts).toHaveLength(MAX_COLOR_TEXTS);
    expect(colors.textsNotRead).toBe(4);
    expect(colors.hiddenTexts).toBe(1);
  });

  it("marks text in or part of a disabled control", async () => {
    const colors = await colorsOf(`
      <button disabled>Disabled button</button>
      <label for="off">Disabled field</label><input id="off" disabled>
      <div aria-disabled="true"><span>ARIA disabled</span></div>
      <p>Enabled</p>`);
    expect(colors.texts.filter((entry) => entry.kind === "text").map((entry) => [entry.text, entry.disabled])).toEqual([
      ["Disabled button", true], ["Disabled field", true], ["ARIA disabled", true], ["Enabled", false],
    ]);
  });
});

describe("view-facts colours: boundaries", () => {
  it("reads a field's borders, outline, fill and the background around it", async () => {
    const { page, close } = await openHtml(browser, `
      <form style="background:#f4f6fa;padding:16px">
        <input aria-label="Low" style="border:1px solid #ccc;background:#fff">
        <input aria-label="Line" style="border:0;border-bottom:2px solid #333;background:transparent">
        <input aria-label="Ringed" style="border:0;outline:2px solid #1d5bbf;box-shadow:0 0 0 1px #000">
        <input type="checkbox" aria-label="Native">
        <button style="border:0;background:#eee">Text button</button>
        <button aria-label="Close" style="border:0;background:#eee"><svg width="16" height="16"><path d="M0 0L16 16" stroke="#000"/></svg></button>
        <input disabled aria-label="Off">
      </form>`);
    try {
      const colors = await readColors(page);
      const { snapshot } = await captureTree(page);
      const at = (role: string, name: string) => colors.boundaries.find((entry) => entry.key === keyOf(snapshot, role, name))!;
      expect(at("textbox", "Low")).toMatchObject({ kind: "field", role: "textbox", fill: rgb(255, 255, 255), adjacent: rgb(0xf4, 0xf6, 0xfa), backgroundKnown: true, shadow: false });
      expect(at("textbox", "Low").edges).toEqual((["top", "right", "bottom", "left"] as const).map((side) => ({ side, widthPx: 1, painted: rgb(0xcc, 0xcc, 0xcc) })));
      expect(at("textbox", "Line")).toMatchObject({ fill: rgb(0xf4, 0xf6, 0xfa), edges: [{ side: "bottom", widthPx: 2, painted: rgb(0x33, 0x33, 0x33) }] });
      expect(at("textbox", "Ringed")).toMatchObject({ shadow: true, edges: [{ side: "outline", widthPx: 2, painted: rgb(0x1d, 0x5b, 0xbf) }] });
      expect(at("checkbox", "Native")).toMatchObject({ kind: "field", nativeAppearance: true });
      expect(at("button", "Text button")).toMatchObject({ kind: "button", hasText: true });
      expect(at("button", "Close")).toMatchObject({ kind: "button", hasText: false, fill: rgb(0xee, 0xee, 0xee) });
      expect(at("textbox", "Off")).toMatchObject({ disabled: true });
    } finally {
      await close();
    }
  });

  it("is unknown for a field over a gradient", async () => {
    const colors = await colorsOf(`<div style="background:linear-gradient(#fff,#000);padding:20px"><input aria-label="Email"></div>`);
    expect(colors.boundaries).toMatchObject([{ backgroundKnown: false, unknown: ["gradient"], edges: [] }]);
  });

  it("is unknown for a field whose fill an inset shadow paints over", async () => {
    const colors = await colorsOf(`<input aria-label="Email" style="border:1px solid #fff;background:#fff;box-shadow:inset 0 0 0 9999px #000">`);
    expect(colors.boundaries).toMatchObject([{ backgroundKnown: false, unknown: ["shadow"], edges: [] }]);
  });
});

describe("view-facts colours: the probe", () => {
  it("rides on the view facts and changes nothing on the page", async () => {
    const { page, close } = await openHtml(browser, `<main><p style="color:#777">Grey</p><input placeholder="Email"><button>Go</button></main>`);
    try {
      const dom = (target: Page) => target.evaluate(() => document.documentElement.outerHTML);
      const before = await dom(page);
      const facts = await readViewFacts(page, { resampleMs: 10 });
      expect(facts.colors?.texts.map((entry) => entry.text)).toEqual(["Grey", "Go", "Email"]);
      expect(await dom(page)).toBe(before);
      expect(await readViewFacts(page, { resampleMs: 10 })).toEqual(facts);
    } finally {
      await close();
    }
  });
});
