import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, readLinks } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

// Token-shaped values built from parts, so the literal never sits in the diff as one string.
const TOKEN = ["Zx9", "Qp4LmN7rT2vW8yB3cD6fH1jK5sA0gE"].join(""); // scrub:allow fake token for the test
const OTHER_TOKEN = ["abc", "DEF123ghi456JKL789mno012PQR345st"].join(""); // scrub:allow fake token for the test

const PAGE = `
  <header>
    <nav aria-label="Main">
      <a href="/about?ref=nav#team">About</a>
      <a href="https://elsewhere.test/path?campaign=spring">Partner</a>
      <a href="mailto:help@example.com?subject=Hi">Email us</a>
      <a href="tel:+15550123456">Call us</a>
    </nav>
  </header>
  <main>
    <a href="/reset/${TOKEN}?code=${OTHER_TOKEN}">Reset</a>
    <a href="/users/someone%40example.com/profile">Profile</a>
    <a href="#top">Top</a>
    <a href="javascript:void 0">Script</a>
    <a href="//elsewhere.test/x">Mirror</a>
    <a href="https://person:secret@capture.test/account">Account</a>
    <a href="ftp://capture.test/file">File</a>
    <span role="link" tabindex="0">Pretend</span>
    <svg width="20" height="20"><a href="/svg-target"><text x="0" y="15">Shape</text></a></svg>
  </main>
  <footer><a href="help/faq">Help</a></footer>`;

describe("readLinks", () => {
  it("records same-origin links as page ids with no query or fragment, and other targets as a kind", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const tree = await captureTree(page);
    const links = await readLinks(page, tree);
    const byName = Object.fromEntries(links.map((link) => [link.name, link]));

    expect(byName["About"]!.target).toEqual({ kind: "page", page: "/about" });
    expect(byName["Partner"]!.target).toEqual({ kind: "external" });
    expect(byName["Email us"]!.target).toEqual({ kind: "mailto" });
    expect(byName["Call us"]!.target).toEqual({ kind: "tel" });
    expect(byName["Top"]!.target).toEqual({ kind: "page", page: "/" });
    expect(byName["Script"]!.target).toEqual({ kind: "other" });
    expect(byName["Mirror"]!.target).toEqual({ kind: "external" });
    expect(byName["Account"]!.target).toEqual({ kind: "page", page: "/account" });
    expect(byName["File"]!.target).toEqual({ kind: "other" });
    expect(byName["Pretend"]!.target).toEqual({ kind: "other" });
    expect(byName["Shape"]!.target).toEqual({ kind: "page", page: "/svg-target" });
    expect(byName["Help"]!.target).toEqual({ kind: "page", page: "/help/faq" });
    expect(byName["About"]!.key).toBe(keyOf(tree.snapshot, "link", "About"));
    await close();
  });

  it("scrubs a token or an email in a path and keeps nothing of the query, another origin or an address", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const links = await readLinks(page, await captureTree(page));
    const byName = Object.fromEntries(links.map((link) => [link.name, link]));
    expect(byName["Reset"]!.target).toEqual({ kind: "page", page: "/reset/[token]" });
    expect(byName["Profile"]!.target).toEqual({ kind: "page", page: "/users/[email]/profile" });

    const text = JSON.stringify(links);
    for (const leak of [TOKEN, OTHER_TOKEN, "elsewhere", "campaign", "help@", "example.com", "5550123456", "subject", "ref=", "team", "secret", "person"]) {
      expect(text).not.toContain(leak);
    }
    await close();
  });

  it("places each link in its landmark region, numbered in document order there", async () => {
    const { page, close } = await openHtml(
      browser,
      `<nav aria-label="Main"><a href="/a">A</a><a href="/b">B</a></nav>
       <main><a href="/c">C</a><section aria-label="Related"><a href="/d">D</a></section><a href="/e">E</a></main>
       <nav aria-label="Main"><a href="/f">F</a></nav>
       <a href="/g">G</a>`,
    );
    const links = await readLinks(page, await captureTree(page));
    expect(links.map((link) => [link.name, link.region, link.position])).toEqual([
      ["A", "navigation[Main]", 0],
      ["B", "navigation[Main]", 1],
      ["C", "main", 0],
      ["D", "main/region[Related]", 0],
      ["E", "main", 1],
      ["F", "navigation[Main]#2", 0],
      ["G", "document", 0],
    ]);
    await close();
  });

  it("resolves a relative href against the document's base and takes the site's origin when given", async () => {
    const { page, close } = await openHtml(browser, `<base href="https://capture.test/docs/"><a href="guide">Guide</a><a href="https://other.test/x">Other</a>`);
    const tree = await captureTree(page);
    expect((await readLinks(page, tree)).map((link) => link.target)).toEqual([{ kind: "page", page: "/docs/guide" }, { kind: "external" }]);
    expect((await readLinks(page, tree, { origin: "https://other.test" })).map((link) => link.target)).toEqual([
      { kind: "external" },
      { kind: "page", page: "/x" },
    ]);
    expect((await readLinks(page, tree, { origin: "https://capture.test/" })).map((link) => link.target)).toEqual([
      { kind: "page", page: "/docs/guide" },
      { kind: "external" },
    ]);
    await close();
  });

  it("is read-only: no event reaches the page and focus stays where it was", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      // mouseover, mousemove and pointerover are left out: Chromium sends them into a freshly loaded page by itself,
      // with nothing done to it (about 1 page in 9 under CPU load, issue #132), so seeing one doesn't show readLinks
      // did anything. A focus, click or key press still shows up in the events below (decision 0048).
      for (const type of ["click", "focus", "focusin", "blur", "keydown", "pointerdown"]) {
        document.addEventListener(type, () => seen.push(type), true);
      }
    });
    const before = await page.evaluate(() => document.activeElement?.tagName);
    await readLinks(page, await captureTree(page));
    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe(before);
    await close();
  });

  it("returns no facts for a page with no links", async () => {
    const { page, close } = await openHtml(browser, `<main><p>Nothing to follow.</p></main>`);
    expect(await readLinks(page, await captureTree(page))).toEqual([]);
    await close();
  });
});
