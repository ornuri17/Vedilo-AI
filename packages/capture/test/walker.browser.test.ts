import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureTree, readingStream } from "../src/index.ts";
import { keyOf, launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const PAGE = `
  <header><p>Acme</p></header>
  <main>
    <h1>Create an account</h1>
    <div><div><p>Intro text.</p></div></div>
    <form aria-label="Account">
      <label for="e">Email</label>
      <input id="e" aria-describedby="h"><p id="h">We never share it.</p>
      <button type="submit"><span>Create</span> account</button>
      <p hidden>Hidden text</p>
      <p aria-hidden="true">Decorative</p>
    </form>
  </main>
  <footer><a href="#p">Privacy</a></footer>`;

describe("Browse Mode reading stream", () => {
  it("reads text, controls and headings in document order with landmark boundaries", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const stream = readingStream((await captureTree(page)).snapshot);
    expect(stream.items.map((item) => `${item.kind}:${item.text}`)).toEqual([
      "landmark-start:",
      "text:Acme",
      "landmark-end:",
      "landmark-start:",
      "heading:Create an account",
      "text:Intro text.",
      "landmark-start:Account",
      "control:Email",
      "text:We never share it.",
      "control:Create account",
      "landmark-end:Account",
      "landmark-end:",
      "landmark-start:",
      "control:Privacy",
      "landmark-end:",
    ]);
    await close();
  });

  it("announces nothing twice: a label merges into its control and a control's own text isn't read again", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const stream = readingStream((await captureTree(page)).snapshot);
    const texts = stream.items.map((item) => item.text);
    expect(texts.filter((text) => text === "Email")).toHaveLength(1);
    expect(texts).not.toContain("Create");
    expect(texts).not.toContain("Hidden text");
    expect(texts).not.toContain("Decorative");
    await close();
  });

  it("builds the quick-navigation lists and gives every item bounds", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const { snapshot } = await captureTree(page);
    const stream = readingStream(snapshot);
    expect(stream.headings).toEqual([keyOf(snapshot, "heading", "Create an account")]);
    expect(stream.landmarks.map((key) => snapshot.nodes[key]!.role)).toEqual(["banner", "main", "form", "contentinfo"]);
    expect(stream.formFields.map((key) => snapshot.nodes[key]!.name)).toEqual(["Email", "Create account"]);
    expect(stream.items.find((item) => item.kind === "control" && item.text === "Email")?.description).toBe("We never share it.");
    expect(stream.items.filter((item) => item.kind === "text" || item.kind === "control").every((item) => item.bounds)).toBe(true);
    await close();
  });
});
