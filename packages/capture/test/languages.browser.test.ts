// The language-attribute reader (decision #194) on pages built here: lang and xml:lang below <html>
// (in no namespace and in the XML one), the tree key (its own or the nearest ancestor's), the length
// of the text, hidden elements, open shadow roots, the scrubbed and cut values and the cap.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LanguageAttributeFacts, LanguagesFacts } from "@ally-ai/shared";
import { captureTree, readLanguages } from "../src/index.ts";
import { MAX_LANGUAGES } from "../src/languages.ts";
import { launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => {
  browser = await launch();
});
afterAll(async () => browser?.close());

async function languagesOf(body: string): Promise<LanguagesFacts> {
  const { page, close } = await openHtml(browser, body);
  try {
    const tree = await captureTree(page);
    const facts = await readLanguages(page, tree);
    if (!facts) throw new Error("no language facts");
    for (const entry of facts.languages) if (entry.key !== undefined) expect(tree.snapshot.nodes[entry.key], entry.tag).toBeDefined();
    return facts;
  } finally {
    await close();
  }
}

/** Only the fields a test names, so each test reads as the facts it is about. */
const pick = (entries: LanguageAttributeFacts[], ...fields: (keyof LanguageAttributeFacts)[]) => entries.map((entry) => Object.fromEntries(fields.map((field) => [field, entry[field]])));
const text = (value: string) => ({ text: value, cut: false });

describe("readLanguages", () => {
  it("reads every lang and xml:lang below <html>, in document order, and never <html>'s own", async () => {
    const { languages, languagesNotRead } = await languagesOf(`
      <p lang="xx-invalid-tag">Ceci est faux</p>
      <p>Our motto is <span lang="fr">joie de vivre</span>, <span lang="">unknown</span> and <b xml:lang="es">hola</b>.</p>
      <svg width="40" height="20"><text x="0" y="15" xml:lang="it">ciao</text></svg>
      <p lang="de" xml:lang="de">Hallo</p>`);
    expect(languagesNotRead).toBe(0);
    expect(pick(languages, "tag", "lang", "xmlLang", "xmlLangCounts", "textLength", "hidden")).toEqual([
      { tag: "p", lang: text("xx-invalid-tag"), xmlLang: null, xmlLangCounts: false, textLength: 13, hidden: false },
      { tag: "span", lang: text("fr"), xmlLang: null, xmlLangCounts: false, textLength: 13, hidden: false },
      { tag: "span", lang: text(""), xmlLang: null, xmlLangCounts: false, textLength: 7, hidden: false },
      // On an HTML element of an HTML page, xml:lang is an attribute in no namespace and sets nothing.
      { tag: "b", lang: null, xmlLang: text("es"), xmlLangCounts: false, textLength: 4, hidden: false },
      // In an svg the parser puts xml:lang in the XML namespace, where it sets the language.
      { tag: "text", lang: null, xmlLang: text("it"), xmlLangCounts: true, textLength: 4, hidden: false },
      { tag: "p", lang: text("de"), xmlLang: text("de"), xmlLangCounts: false, textLength: 5, hidden: false },
    ]);
  });

  it("keys an element in the tree by its own key, and one that isn't by its nearest ancestor's", async () => {
    const { page, close } = await openHtml(browser, `<p id="para">Read <span lang="fr">joie de vivre</span> here</p><main><div><div><span lang="de">Hallo</span></div></div></main><p lang="en-GB">Colour</p>`);
    try {
      const tree = await captureTree(page);
      const facts = (await readLanguages(page, tree))!;
      const roles = facts.languages.map((entry) => [entry.tag, entry.key === undefined ? null : tree.snapshot.nodes[entry.key]!.role, entry.keyIsAncestor]);
      expect(roles).toEqual([
        ["span", "paragraph", true],
        ["span", "main", true],
        ["p", "paragraph", false],
      ]);
      // The ancestor is the one around the span, not just any paragraph.
      expect(facts.languages[0]!.key).not.toBe(facts.languages[2]!.key);
    } finally {
      await close();
    }
  });

  it("marks hidden elements, but not a title, and keeps display: contents shown", async () => {
    const { languages } = await languagesOf(`
      <p lang="fr" hidden>caché</p>
      <p lang="fr" style="visibility: hidden">caché</p>
      <div aria-hidden="true"><span lang="fr">caché</span></div>
      <span lang="fr" style="display: contents">montré</span>
      <svg width="20" height="20" role="img"><title lang="fr">Graphique</title><rect width="5" height="5"/></svg>`);
    expect(pick(languages, "tag", "hidden")).toEqual([
      { tag: "p", hidden: true },
      { tag: "p", hidden: true },
      { tag: "span", hidden: true },
      { tag: "span", hidden: false },
      { tag: "title", hidden: false },
    ]);
  });

  it("reads elements in open shadow roots", async () => {
    const { languages } = await languagesOf(`<div id="host"></div><script>
      document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<p lang="xx-invalid-tag">Inside</p>';
    </script>`);
    expect(pick(languages, "tag", "lang", "textLength")).toEqual([{ tag: "p", lang: text("xx-invalid-tag"), textLength: 6 }]);
  });

  it("scrubs a value, cuts a long one, and says so", async () => {
    const long = `en-${"a".repeat(100)}`;
    const { languages } = await languagesOf(`<p lang="someone@example.com">a</p><p lang="${long}">b</p><p lang="  ">c</p>`);
    expect(languages.map((entry) => entry.lang)).toEqual([
      { text: "[email]", cut: true },
      { text: long.slice(0, 80), cut: true },
      { text: "  ", cut: false },
    ]);
    expect(JSON.stringify(languages)).not.toContain("example.com");
  });

  it("gives an empty list for a page with a lang only on <html>", async () => {
    expect(await languagesOf(`<p>Plain text</p>`)).toEqual({ languages: [], languagesNotRead: 0 });
  });

  it("reads at most MAX_LANGUAGES elements and counts the rest", async () => {
    const { languages, languagesNotRead } = await languagesOf(Array.from({ length: MAX_LANGUAGES + 7 }, (_, index) => `<span lang="fr">${index}</span>`).join(" "));
    expect(languages).toHaveLength(MAX_LANGUAGES);
    expect(languagesNotRead).toBe(7);
  });
});
