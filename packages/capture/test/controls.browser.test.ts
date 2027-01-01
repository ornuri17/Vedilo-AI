// The controls part of the view-facts probe (decision #95) on pages built in the test: the label each
// control shows and what in it is hidden, cut off, an image or generated; whether it sits in a
// sentence; whether the browser or an author rule sets its size; whether a pointer can reach it; and
// that it changes nothing on the page.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ControlFacts, ControlsFacts } from "@vedilo/shared";
import { authorSetsSize, captureTree, labelSourceOf, MAX_CONTROLS, readControls, readViewFacts } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";
import { ligatureFont } from "./ligature-font.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => {
  await browser?.close();
});

/** The facts of every control on the page, by role and name. */
async function controlsOn(body: string): Promise<{ facts: ControlsFacts; of(role: string, name: string): ControlFacts }> {
  const { page, close } = await openHtml(browser, body);
  try {
    const tree = await captureTree(page);
    const facts = await readControls(page, tree);
    return {
      facts,
      of(role, name) {
        const key = keyOf(tree.snapshot, role, name);
        const found = facts.controls.find((entry) => entry.key === key);
        if (!found) throw new Error(`no facts for ${role} "${name}"`);
        return found;
      },
    };
  } finally {
    await close();
  }
}

const SR_ONLY = "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap";
const ICON = "width:16px;height:16px;padding:0;border:0";
const LABEL = { cut: false, hidden: false, clipped: false, image: false, generated: false };

describe("view-facts controls: the visible label", () => {
  it("reads a control's contents and a field's label elements, superseded by aria-label or not", async () => {
    const { of } = await controlsOn(`<main>
      <button aria-label="Go">Submit order</button>
      <a href="/a">Read <b>the</b> docs</a>
      <label for="email">Email <b>address</b></label><input id="email" aria-label="Mail">
      <label>Remember me <input type="checkbox"></label>
      <input id="two"><label for="two">First</label><label for="two">Second</label>
      <input type="submit" value="Send it" aria-label="Go now">
      <button aria-label="Close"><span aria-hidden="true">Shut</span></button>
    </main>`);
    expect(of("button", "Go").label).toEqual({ from: "contents", text: "Submit order", ...LABEL });
    expect(of("link", "Read the docs").label).toEqual({ from: "contents", text: "Read the docs", ...LABEL });
    expect(of("textbox", "Mail").label).toEqual({ from: "label", text: "Email address", ...LABEL });
    expect(of("checkbox", "Remember me ").label).toEqual({ from: "label", text: "Remember me", ...LABEL });
    expect(of("textbox", "First Second").label?.text).toBe("First Second");
    // An input button shows its value; aria-hidden text is still on the screen.
    expect(of("button", "Go now").label?.text).toBe("Send it");
    expect(of("button", "Close").label?.text).toBe("Shut");
  });

  it("puts a space between blocks and at a line break, and gives no label where nothing gives one", async () => {
    const { of } = await controlsOn(`<main>
      <button aria-label="Buy now"><span style="display:block">Buy</span><span style="display:block">now</span></button>
      <button>Save<br>draft</button>
      <label for="note">Your<br><b>note</b></label><input id="note">
      <button aria-label="Kept"><b>Bold</b><br style="display:none">face</button>
      <button aria-label="Hidden break">Sub<span style="display:none"><br></span>mit</button>
      <button aria-label="Search" style="${ICON}"><svg aria-hidden="true" width="16" height="16"></svg></button>
      <input type="checkbox" aria-label="Alone">
      <input aria-label="Bare">
    </main>`);
    expect(of("button", "Buy now").label?.text).toBe("Buy now");
    expect(of("button", "Save draft").label?.text).toBe("Save draft");
    expect(of("textbox", "Your note").label?.text).toBe("Your note");
    expect(of("button", "Kept").label?.text).toBe("Boldface");
    expect(of("button", "Hidden break").label?.text).toBe("Submit");
    expect(of("button", "Search").label).toBeUndefined();
    expect(of("checkbox", "Alone").label).toBeUndefined();
    expect(of("textbox", "Bare").label).toBeUndefined();
  });

  it("marks text no one sees as hidden, and keeps only the shown text", async () => {
    const { of } = await controlsOn(`<main>
      <button aria-label="Go"><span style="${SR_ONLY}">Submit order</span></button>
      <a href="/docs" aria-label="Docs">Docs<span style="${SR_ONLY}"> (opens in a new tab)</span></a>
      <button aria-label="One"><span style="visibility:hidden">Hidden</span>Seen</button>
      <button aria-label="Two"><span style="opacity:0">Faded</span>Seen</button>
      <button aria-label="Three"><span style="color:transparent">Clear</span>Seen</button>
      <label for="gone" style="display:none">Gone</label><input id="gone" aria-label="Away">
    </main>`);
    expect(of("button", "Go").label).toEqual({ from: "contents", text: "", ...LABEL, hidden: true });
    expect(of("link", "Docs").label).toEqual({ from: "contents", text: "Docs", ...LABEL, hidden: true });
    for (const name of ["One", "Two", "Three"]) expect(of("button", name).label).toEqual({ from: "contents", text: "Seen", ...LABEL, hidden: true });
    expect(of("textbox", "Away").label).toEqual({ from: "label", text: "", ...LABEL, hidden: true });
  });

  it("marks text cut off by an ellipsis or an ancestor that clips it", async () => {
    const { of } = await controlsOn(`<main>
      <button aria-label="Go" style="width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Submit your order now</button>
      <div style="width:50px;height:20px;overflow:hidden"><a href="/x" aria-label="Gone" style="white-space:nowrap">A link that runs past its box</a></div>
      <button aria-label="Fits" style="overflow:hidden">Fits</button>
      <div style="height:100px;overflow:auto"><div style="height:400px"></div><button aria-label="Below">Scrolled away</button></div>
    </main>`);
    expect(of("button", "Go").label?.clipped).toBe(true);
    expect(of("link", "Gone").label?.clipped).toBe(true);
    expect(of("button", "Fits").label?.clipped).toBe(false);
    // A scroll box only scrolls the text away: it is not cut off.
    expect(of("button", "Below").label?.clipped).toBe(false);
  });

  it("marks an image with a text alternative, an image input and text CSS adds", async () => {
    const image = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
    const { of } = await controlsOn(`<style>.next::after{content:" Next"}.arrow::after{content:"\\2192"}</style><main>
      <button aria-label="Go"><img alt="Submit order" src="${image}" width="40" height="20"></button>
      <button aria-label="Info"><svg width="16" height="16"><title>About</title></svg></button>
      <input type="image" alt="Search" src="${image}" width="24" height="24" aria-label="Find">
      <button class="next" aria-label="Forward">Go</button>
      <button class="arrow" aria-label="Onward">Go</button>
    </main>`);
    expect(of("button", "Go").label).toEqual({ from: "contents", text: "", ...LABEL, image: true });
    expect(of("button", "Info").label?.image).toBe(true);
    expect(of("button", "Find").label?.image).toBe(true);
    expect(of("button", "Forward").label).toEqual({ from: "contents", text: "Go", ...LABEL, generated: true });
    // An arrow has no letter or digit.
    expect(of("button", "Onward").label?.generated).toBe(false);
  });

  it("scrubs the label and cuts it to 200 characters", async () => {
    const long = "word ".repeat(60).trim();
    const { of } = await controlsOn(`<main><a href="/m" aria-label="Write">Write to help@example.com</a><button aria-label="Long">${long}</button></main>`);
    expect(of("link", "Write").label?.text).toBe("Write to [email]");
    const cut = of("button", "Long").label!;
    expect(cut.cut).toBe(true);
    expect(cut.text.length).toBeLessThanOrEqual(200);
    expect(long.startsWith(cut.text)).toBe(true);
  });
});

describe("view-facts controls: words an icon font draws (#294)", () => {
  const FONT = `url(data:font/ttf;base64,${ligatureFont(["more_vert", "menu", "shopping_cart", "delete", "add", "search"]).toString("base64")}) format("truetype")`;
  // The font fails to load: the server answers its URL with a page, so it is laid out in the fallback.
  const MISSING = `url(/icons.ttf) format("truetype")`;
  const ICON_CSS = "font-weight:normal;font-style:normal;font-size:24px;line-height:1;letter-spacing:normal;text-transform:none;display:inline-block;white-space:nowrap;word-wrap:normal;direction:ltr;font-feature-settings:'liga'";
  const styles = (source: string) => `<style>
    @font-face{font-family:"Material Icons";src:${source}}
    @font-face{font-family:"Material Symbols Outlined";src:${source}}
    @font-face{font-family:"App Glyphs";src:${source}}
    .material-icons{font-family:"Material Icons";${ICON_CSS}}
    .material-symbols-outlined{font-family:"Material Symbols Outlined";${ICON_CSS}}
    mat-icon{font-family:"App Glyphs";${ICON_CSS}}
    .glyph{font-family:"App Glyphs";${ICON_CSS}}
  </style>`;

  /** The controls' facts once the fonts have loaded or failed, and whether the icon font loaded. */
  async function iconControls(source: string, body: string) {
    const { page, close } = await openHtml(browser, `${styles(source)}<main>${body}</main>`);
    try {
      const status = await page.evaluate(async () => {
        await document.fonts.ready;
        const statuses: string[] = [];
        document.fonts.forEach((face) => statuses.push(face.status));
        return statuses;
      });
      const tree = await captureTree(page);
      const facts = await readControls(page, tree);
      return { status, of: (role: string, name: string) => facts.controls.find((entry) => entry.key === keyOf(tree.snapshot, role, name))! };
    } finally {
      await close();
    }
  }

  const ICONS = `
    <button aria-label="Open menu"><span class="material-icons" aria-hidden="true">more_vert</span></button>
    <button aria-label="Toggle navigation"><span class="material-icons">menu</span></button>
    <a href="/cart" aria-label="Cart, 3 items"><span class="material-icons">shopping_cart</span></a>
    <button aria-label="Add item"><span class="material-symbols-outlined">add</span></button>
    <button aria-label="More actions"><mat-icon aria-hidden="true">more_vert</mat-icon></button>
    <button aria-label="Delete file"><span class="material-icons">delete</span> Delete</button>`;
  const ICON_ONLY: [string, string, string][] = [
    ["button", "Open menu", "more_vert"], ["button", "Toggle navigation", "menu"], ["link", "Cart, 3 items", "shopping_cart"], ["button", "Add item", "add"], ["button", "More actions", "more_vert"],
  ];

  for (const [loaded, source] of [[true, FONT], [false, MISSING]] as const) {
    it(`leaves an icon's word out of the label, with the icon font ${loaded ? "loaded" : "not loaded"}`, async () => {
      const { status, of } = await iconControls(source, ICONS);
      expect(new Set(status)).toEqual(new Set([loaded ? "loaded" : "error"]));
      for (const [role, name, word] of ICON_ONLY) expect(of(role, name).label, name).toEqual({ from: "contents", text: "", ...LABEL, icon: true, textWithIcons: word });
      expect(of("button", "Delete file").label).toEqual({ from: "contents", text: "Delete", ...LABEL, icon: true, textWithIcons: "delete Delete" });
    });
  }

  it("finds any ligature icon font by its one-glyph width once it is loaded, and reads its word as text when it isn't", async () => {
    const body = `<button aria-label="Find"><span class="glyph">search</span></button>`;
    expect((await iconControls(FONT, body)).of("button", "Find").label).toEqual({ from: "contents", text: "", ...LABEL, icon: true, textWithIcons: "search" });
    expect((await iconControls(MISSING, body)).of("button", "Find").label).toEqual({ from: "contents", text: "search", ...LABEL });
  });

  it("keeps real text as text: long words, one-word controls and words with no spaces, in any font, size, spacing or scale", async () => {
    const words: [string, string, string][] = [
      ["button", "Join", "Subscribe"],
      ["button", "Go", "Internationalization"],
      ["link", "Read", "Supercalifragilisticexpialidocious"],
      ["button", "Start", "Go"],
      ["button", "Sick", "ill"],
      ["link", "Office hours", "Office"],
      ["button", "Sign up now", "sign_up"],
      ["button", "Wide", "Go"],
      ["button", "Tight", "Subscribe"],
      ["button", "Small", "Go"],
      ["button", "Shout", "go"],
      ["link", "Narrow", "ill"],
      ["button", "Mono", "ok"],
      ["button", "Serif", "fi"],
    ];
    const styleFor: Record<string, string> = {
      Wide: "letter-spacing:0.5em", Tight: "letter-spacing:-0.2em", Small: "transform:scale(0.3)", Shout: "text-transform:uppercase",
      Narrow: 'font:12px "Liberation Sans Narrow", "Arial Narrow", sans-serif', Mono: "font-family:monospace", Serif: "font-family:serif;font-size:40px",
    };
    const body = words
      .map(([role, name, text]) => {
        const style = styleFor[name] ? ` style='${styleFor[name]}'` : "";
        return role === "link" ? `<a href="/x"${style} aria-label="${name}">${text}</a>` : `<button${style} aria-label="${name}">${text}</button>`;
      })
      .join("");
    const { of } = await iconControls(FONT, `<div style="display:flex;flex-direction:column;align-items:start;gap:8px">${body}</div>`);
    for (const [role, name, text] of words) expect(of(role, name).label, name).toEqual({ from: "contents", text, ...LABEL });
  });

  // Joined (Arabic), conjunct (Devanagari, Bengali) and other scripts, and emoji sequences; then ASCII
  // words, which the width test does read, in every caps variant.
  const SHAPED = ["لا", "أنا لا أوافق", "بحث", "क्या", "हिंदी में खोज", "কি", "আমি কি করব", "שלח", "搜索", "ค้นหา", "தேடு", "🇺🇸", "👨‍👩‍👧"];
  const WORDS = ["Go", "PDF", "ok", "Subscribe", "ill", "fi"];
  const CAPS = ["normal", "small-caps", "all-small-caps", "petite-caps", "all-petite-caps", "unicase", "titling-caps"];
  for (const font of ["sans-serif", "serif", "monospace"]) {
    it(`keeps real text as text in any script, in emoji and in every caps variant, alone or between two words: ${font}`, async () => {
      const cases = [
        ...SHAPED.flatMap((text) => ["normal", "all-small-caps"].map((variant) => ({ text, variant }))),
        ...WORDS.flatMap((text) => CAPS.map((variant) => ({ text, variant }))),
      ];
      const style = (variant: string) => `font-family:${font};font-variant-caps:${variant}`;
      const body = cases
        .map(({ text, variant }, at) => `<button style="${style(variant)}" aria-label="c${at}">${text}</button><button style="${style(variant)}" aria-label="m${at}">Say <b>${text}</b> now</button>`)
        .join("");
      const { of } = await iconControls(FONT, `<div style="display:flex;flex-wrap:wrap;gap:8px">${body}</div>`);
      cases.forEach(({ text, variant }, at) => {
        expect(of("button", `c${at}`).label, `${variant} ${text}`).toEqual({ from: "contents", text, ...LABEL });
        expect(of("button", `m${at}`).label, `${variant} ${text}`).toEqual({ from: "contents", text: `Say ${text} now`, ...LABEL });
      });
    });
  }

  it("keeps a misread word's text in place, between the texts around it", async () => {
    const { of } = await iconControls(MISSING, `<button aria-label="Open the menu">Open <span class="material-icons">the</span> menu</button><button aria-label="A">Tap<br><mat-icon>add</mat-icon><br>here</button>`);
    expect(of("button", "Open the menu").label).toEqual({ from: "contents", text: "Open menu", ...LABEL, icon: true, textWithIcons: "Open the menu" });
    expect(of("button", "A").label).toEqual({ from: "contents", text: "Tap here", ...LABEL, icon: true, textWithIcons: "Tap add here" });
  });
});

describe("view-facts controls: inline, size and reach", () => {
  it("tells a link in a sentence from links on their own or between separators", async () => {
    const { of } = await controlsOn(`<main>
      <p>By signing up you agree to our <a href="/terms">Terms</a>.</p>
      <ul><li><a href="/home">Home</a></li></ul>
      <p><a href="/learn">Learn more</a></p>
      <p><a href="/privacy">Privacy</a> | <a href="/help">Help</a></p>
      <p>Pick one <button>Inline block</button> here.</p>
      <p style="font:14px/1.5 sans-serif">You agree to the <button style="padding:0;border:0;font:inherit;background:none">Terms of Service</button>.</p>
      <p style="font:14px/1.5 sans-serif">Format it <button aria-label="Bold" style="width:16px;height:16px;padding:0;border:0"></button> here.</p>
      <p style="font:14px/1.5 sans-serif"><button style="padding:0;border:0;font:inherit">Alone</button></p>
      <p style="font:14px/normal sans-serif">You accept the <button style="padding:0;border:0;font:inherit;background:none">Conditions</button>.</p>
      <p style="font:14px/normal sans-serif">Tilt it <button aria-label="Italic" style="width:16px;height:16px;padding:0;border:0"></button> here.</p>
      <p style="font:14px/normal sans-serif">Pick a <button style="font:inherit">Padded</button> here.</p>
      <p style="font:16px/normal sans-serif">Read the <button style="padding:0;border:0;font:inherit;background:none">Privacy notice</button>.</p>
      <p style="font:16px/normal serif">Read the <button style="padding:0;border:0;font:inherit;background:none">House rules</button>.</p>
      <p style="font:13px/normal FreeSans">Read the <button style="padding:0;border:0;font:inherit;background:none">Cookie policy</button>.</p>
      <p style="font:16px/normal FreeSans">Read the <button style="padding:0;border:0;font:inherit;background:none">Data policy</button>.</p>
      <p style="font:18px/normal 'WenQuanYi Zen Hei'">Read the <button style="padding:0;border:0;font:inherit;background:none">Site rules</button>.</p>
      <p style="font:16px/normal FreeSans">Read the <button style="height:40px;padding:0;border:0;font:inherit;background:none">Tall</button>.</p>
      <p style="font:16px/normal FreeSans">Read the <button style="padding:0;border:0;font:13px FreeSans;background:none">Smaller</button>.</p>
      <p style="font:16px/normal sans-serif">Read the <button style="padding:0;border:1px solid;font:inherit;background:none">Framed</button>.</p>
      <p style="font:16px/normal sans-serif">Read the <button style="padding:1px 0;border:0;font:inherit;background:none">Spaced</button>.</p>
      <div>Intro text<div><a href="/nested">Nested</a></div></div>
    </main>`);
    expect(of("link", "Terms").inline).toBe(true);
    for (const name of ["Home", "Learn more", "Privacy", "Help", "Nested"]) expect(of("link", name).inline, name).toBe(false);
    // A button is inline-block: in a sentence only when its height is the sentence's line-height.
    expect(of("button", "Terms of Service").inline).toBe(true);
    // Under line-height: normal the line is measured: a text line of the sentence and of the button.
    expect(of("button", "Conditions").inline).toBe(true);
    // There the line holds the font's line gap, so the button is taller than its text (16px sans-serif: 18 against 17;
    // FreeSans 16 px: 18 against 16; WenQuanYi Zen Hei 18 px: 24 against 22), and still in the sentence.
    for (const name of ["Privacy notice", "House rules", "Cookie policy", "Data policy", "Site rules"]) expect(of("button", name).inline, name).toBe(true);
    // A border, a padding, a set height or a font of its own: those buttons set their own size.
    for (const name of ["Inline block", "Bold", "Alone", "Italic", "Padded", "Framed", "Spaced", "Tall", "Smaller"]) expect(of("button", name).inline, name).toBe(false);
  });

  it("tells a size the browser sets from one an author rule sets", async () => {
    const { of } = await controlsOn(`<style>.reset{padding:0}.small{inline-size:20px}.bare{all:unset}</style><main>
      <input type="checkbox" aria-label="Native">
      <input type="checkbox" aria-label="Sized" style="width:16px;height:16px">
      <button>Plain</button>
      <button class="reset">Reset</button>
      <button class="small">S</button>
      <button class="bare">Bare</button>
      <button style="all:unset;font-size:10px">Unset</button>
      <button aria-label="Icon"><svg width="12" height="12" aria-hidden="true"></svg></button>
      <select aria-label="Pick"><option>One</option></select>
      <a href="/l">Link</a>
    </main>`);
    expect(of("checkbox", "Native").sizedBy).toBe("browser");
    expect(of("button", "Plain").sizedBy).toBe("browser");
    expect(of("combobox", "Pick").sizedBy).toBe("browser");
    for (const [role, name] of [["checkbox", "Sized"], ["button", "Reset"], ["button", "S"], ["button", "Bare"], ["button", "Unset"], ["button", "Icon"], ["link", "Link"]] as const) expect(of(role, name).sizedBy, name).toBe("author");
  });

  it("tells a control a pointer can reach, and a pseudo-element that may widen its hit area", async () => {
    const { of } = await controlsOn(`<style>.wide{position:relative}.wide::after{content:"";position:absolute;inset:-8px}</style><main>
      <a href="#main" style="${SR_ONLY}">Skip to content</a>
      <button style="pointer-events:none">Inert by style</button>
      <div inert><button>Inert</button></div>
      <button style="opacity:0">Invisible</button>
      <button class="wide" style="${ICON}" aria-label="Wide"></button>
      <button>Shown</button>
    </main>`);
    for (const name of ["Skip to content", "Inert by style", "Invisible"]) expect(of(name === "Skip to content" ? "link" : "button", name).shown, name).toBe(false);
    expect(of("button", "Shown").shown).toBe(true);
    expect(of("button", "Wide")).toMatchObject({ shown: true, pseudoHitArea: true });
    expect(of("button", "Shown").pseudoHitArea).toBe(false);
  });

  it("keeps at most 500 controls and counts the rest", async () => {
    const { facts } = await controlsOn(`<main>${Array.from({ length: MAX_CONTROLS + 3 }, (_, index) => `<button>B${index}</button>`).join("")}</main>`);
    expect(facts.controls).toHaveLength(MAX_CONTROLS);
    expect(facts.controlsNotRead).toBe(3);
  });

  it("rides on the view facts and changes nothing on the page", async () => {
    const { page, close } = await openHtml(browser, `<main><label for="e">Email</label><input id="e"><button style="padding:0">Go</button></main>`);
    try {
      const dom = (target: Page) => target.evaluate(() => document.documentElement.outerHTML);
      const before = await dom(page);
      const facts = await readViewFacts(page, { resampleMs: 10 });
      expect(facts.controls?.controls.map((entry) => [entry.role, entry.label?.text, entry.sizedBy])).toEqual([["textbox", "Email", "browser"], ["button", "Go", "author"]]);
      expect(await dom(page)).toBe(before);
      expect(await readViewFacts(page, { resampleMs: 10 })).toEqual(facts);
    } finally {
      await close();
    }
  });
});

describe("view-facts controls: the CDP readers", () => {
  it("takes the label elements before the contents, and skips a label source with no text", () => {
    const labelFor = { type: "relatedElement", nativeSource: "labelfor", value: { value: "Email" }, nativeSourceValue: { relatedNodes: [{ backendDOMNodeId: 7 }] } };
    const contents = { type: "contents", value: { value: "Go" } };
    expect(labelSourceOf([{ type: "attribute" }, labelFor, contents])).toEqual({ from: "label", labels: [7] });
    expect(labelSourceOf([{ ...labelFor, value: { value: " " } }, contents])).toEqual({ from: "contents", value: "Go" });
    expect(labelSourceOf([{ type: "contents" }])).toEqual({ from: "contents", value: "" });
    expect(labelSourceOf([{ type: "attribute" }])).toBeNull();
    expect(labelSourceOf(undefined)).toBeNull();
  });

  it("counts only author rules, the style attribute and HTML attributes that set a size", () => {
    const rule = (origin: string, ...names: string[]) => ({ rule: { origin, style: { cssProperties: names.map((name) => ({ name })) } } });
    expect(authorSetsSize({ matchedCSSRules: [rule("user-agent", "padding-top", "width")] })).toBe(false);
    expect(authorSetsSize({ matchedCSSRules: [rule("regular", "color", "font-size")] })).toBe(false);
    expect(authorSetsSize({ matchedCSSRules: [rule("inspector", "width")] })).toBe(false);
    expect(authorSetsSize({ matchedCSSRules: [rule("regular", "min-block-size")] })).toBe(true);
    expect(authorSetsSize({ matchedCSSRules: [rule("regular", "all")] })).toBe(true);
    expect(authorSetsSize({ inlineStyle: { cssProperties: [{ name: "padding-left" }] } })).toBe(true);
    expect(authorSetsSize({ attributesStyle: { cssProperties: [{ name: "width" }] } })).toBe(true);
    expect(authorSetsSize({ inlineStyle: { cssProperties: [{ name: "width", disabled: true }, { name: "height", parsedOk: false }] } })).toBe(false);
  });
});
