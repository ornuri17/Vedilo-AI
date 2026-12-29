import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EXCERPT_LIMIT, listCandidates, type Candidate } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const BUTTON_LOOK = "display:inline-block;padding:8px 16px;background:#0b57d0;color:#fff;border-radius:4px";

const PAGE = `
  <main>
    <h1>Create an account</h1>
    <p>Plain text in a paragraph.</p>
    <span>Plain text in a span.</span>
    <div class="fake" style="${BUTTON_LOOK}">Continue</div>
    <button type="button" style="${BUTTON_LOOK}">Real button</button>
    <a href="#terms" style="${BUTTON_LOOK}"><span style="background:#000">Real link</span></a>
    <div style="${BUTTON_LOOK};display:none">Gone</div>
    <div aria-hidden="true"></div>
    <div aria-hidden="true" style="position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden">Off screen and hidden</div>
    <div aria-hidden="true" style="${BUTTON_LOOK};opacity:0">Invisible</div>
    <div style="width:200px;height:4px;background:#ccc"></div>
    <div style="width:120px;height:120px;background:#fde"></div>
    <div style="width:120px;height:40px;border:1px solid #999"></div>
  </main>`;

const byText = (candidates: Candidate[], text: string) => candidates.filter((candidate) => candidate.text === text);

describe("perceive: what is visible but missing from the tree", () => {
  it("lists a styled div that looks like a button, and not a real button, hidden elements or decorative boxes", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const candidates = await listCandidates(page);
    expect(candidates).toHaveLength(1);
    const [fake] = candidates;
    expect(fake).toMatchObject({ tag: "div", text: "Continue", cues: ["styled-box"] });
    expect(fake!.id).toMatch(/^candidate-[0-9a-f]{12}$/);
    expect(fake!.bounds.width).toBeGreaterThan(40);
    expect(fake!.bounds.height).toBeGreaterThan(20);
    await close();
  });

  it("lists a clickable or focusable div by its cue, an empty icon box only by its size, and visible text the tree hides", async () => {
    const { page, close } = await openHtml(
      browser,
      `<div style="cursor:pointer"><span>Open menu</span></div>
       <div tabindex="0">Next slide</div>
       <div tabindex="-1">Scripted focus only</div>
       <div style="cursor:pointer;width:24px;height:24px;background:#333"></div>
       <div style="cursor:pointer;width:8px;height:8px;background:#333"></div>
       <p aria-hidden="true">Shown but hidden from the tree</p>`,
    );
    const candidates = await listCandidates(page);
    expect(candidates.map(({ tag, text, cues }) => ({ tag, text, cues }))).toEqual([
      { tag: "div", text: "Open menu", cues: ["pointer-cursor"] },
      { tag: "div", text: "Next slide", cues: ["focusable"] },
      { tag: "div", text: "", cues: ["pointer-cursor"] },
      { tag: "p", text: "Shown but hidden from the tree", cues: ["text-not-in-tree"] },
    ]);
    await close();
  });

  it("lists an element once, at its outermost element, and nothing inside a real control", async () => {
    const { page, close } = await openHtml(
      browser,
      `<div style="cursor:pointer;${BUTTON_LOOK}"><span style="background:#000;display:inline-block">Save</span></div>
       <button><div style="cursor:pointer;${BUTTON_LOOK}" tabindex="0">Inside a button</div></button>
       <div style="cursor:pointer;padding:8px"><input aria-label="Agree" type="checkbox"> Agree</div>`,
    );
    const candidates = await listCandidates(page);
    expect(byText(candidates, "Save")).toHaveLength(1);
    expect(byText(candidates, "Save")[0]!.cues).toEqual(["pointer-cursor", "styled-box"]);
    expect(byText(candidates, "Inside a button")).toEqual([]);
    // A wrapper around a real control is the control's label area, not a disguised control.
    expect(byText(candidates, "Agree")).toEqual([]);
    expect(candidates).toHaveLength(1);
    await close();
  });

  it("does not list a label's text when the label wraps a real checkbox or radio, whose name it is", async () => {
    const { page, close } = await openHtml(
      browser,
      `<label><input type="checkbox"> I agree to the terms</label>
       <fieldset><legend>Plan</legend>
         <label><input type="radio" name="plan"> Free</label>
         <label><input type="radio" name="plan"> <span>Pro</span></label>
       </fieldset>
       <label aria-hidden="true"><input type="checkbox" style="display:none"> Hidden control</label>`,
    );
    const candidates = await listCandidates(page);
    // The last label's control isn't in the tree, so its text really is missing from it.
    expect(candidates.map(({ tag, text, cues }) => ({ tag, text, cues }))).toEqual([
      { tag: "label", text: "Hidden control", cues: ["text-not-in-tree"] },
    ]);
    await close();
  });

  it("carries no verdict, finding or rule, only facts", async () => {
    const { page, close } = await openHtml(browser, PAGE);
    const candidates = await listCandidates(page);
    const keys = (value: unknown): string[] =>
      value && typeof value === "object" ? Object.entries(value).flatMap(([key, item]) => [key, ...keys(item)]) : [];
    expect(keys(candidates).filter((key) => /verdict|finding|rule/i.test(key))).toEqual([]);
    expect(Object.keys(candidates[0]!).sort()).toEqual(["bounds", "cues", "id", "tag", "text"]);
    await close();
  });

  it("scrubs one-time codes and emails in the excerpt, and caps its length", async () => {
    const { page, close } = await openHtml(
      browser,
      `<div style="${BUTTON_LOOK}">Code 482913 sent to jane.doe@example.com</div>
       <div style="${BUTTON_LOOK}">${"Long text ".repeat(20)}then an email at the end: someone.else@example.org</div>`,
    );
    const [short, long] = await listCandidates(page);
    expect(short!.text).toBe("Code [code] sent to [email]");
    expect(long!.text.length).toBeLessThanOrEqual(EXCERPT_LIMIT);
    expect(long!.text.endsWith("…")).toBe(true);
    const all = JSON.stringify([short, long]);
    expect(all).not.toContain("482913");
    expect(all).not.toContain("example.com");
    expect(all).not.toContain("someone.else");
    await close();
  });

  it("drops the word the page-side read cuts into, so no part of an email or code gets past the scrubber", async () => {
    // Two 240-character tokens scrub down to "[token]", so what sits at character 500 lands inside the excerpt.
    const token = (letter: string) => `eyJ${letter.repeat(116)}.${letter.repeat(118)}.c`;
    const head = `${token("a")} ${token("b")} xxx `;
    expect(head.length).toBe(486);
    const { page, close } = await openHtml(
      browser,
      `<div style="${BUTTON_LOOK}">${head}jane.doe@example.com</div>
       <div style="${BUTTON_LOOK}">${head}the code: 48291375 sent</div>`,
    );
    const candidates = await listCandidates(page);
    expect(candidates.map((candidate) => candidate.text)).toEqual(["[token] [token] xxx", "[token] [token] xxx the code:"]);
    const all = JSON.stringify(candidates);
    expect(all).not.toContain("jane");
    expect(all).not.toContain("4829");
    await close();
  });

  it("gives the same ids on a second read, built from structure and not from page text", async () => {
    const { page, close } = await openHtml(browser, `<div tabindex="0">First</div><div tabindex="0">Second</div>`);
    const first = await listCandidates(page);
    await page.evaluate(() => (document.querySelector("div")!.textContent = "First, renamed"));
    const second = await listCandidates(page);
    expect(second.map((candidate) => candidate.id)).toEqual(first.map((candidate) => candidate.id));
    expect(new Set(first.map((candidate) => candidate.id)).size).toBe(2);
    expect(first.every((candidate) => !candidate.id.includes("First"))).toBe(true);
    await close();
  });

  it("walks open shadow roots and gives frames no candidates", async () => {
    const { page, close } = await openHtml(
      browser,
      `<div id="host"></div>
       <iframe srcdoc="<div style='${BUTTON_LOOK}'>In a frame</div>"></iframe>
       <script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<div tabindex="0">In a shadow root</div>';</script>`,
    );
    await page.frameLocator("iframe").locator("div").waitFor();
    const candidates = await listCandidates(page);
    expect(candidates.map((candidate) => candidate.text)).toEqual(["In a shadow root"]);
    await close();
  });
});
