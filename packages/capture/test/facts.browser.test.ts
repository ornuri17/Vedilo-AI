// The view-facts probe (decision 0060) on pages built in the test: what it reads, what it never
// reads (a media source, a URL's credentials), and that it changes nothing on the page.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@ally-ai/shared";
import { MemoryEvidenceStore, observeViewFacts, readViewFacts, type ObserveContext } from "../src/index.ts";
import { launch, toneWav } from "./helpers.ts";

const ORIGIN = "https://facts.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "facts-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });


/** Serves `html` as the whole document, as written, and tone.wav as a 5 s tone. */
async function open(browser: Browser, html: string): Promise<{ page: Page; close(): Promise<void> }> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) =>
    route.request().url().includes("/tone.wav") ? route.fulfill({ status: 200, contentType: "audio/wav", body: toneWav(5) }) : route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`);
  return { page, close: () => context.close() };
}

let browser: Browser;
let playing: Browser;
beforeAll(async () => {
  browser = await launch();
  // The flag a harness launches with so audio may play with sound (a launch option, not a page script).
  playing = await launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
});
afterAll(async () => {
  await browser?.close();
  await playing?.close();
});

const factsOf = async (html: string, on = browser, resampleMs = 300) => {
  const { page, close } = await open(on, html);
  try {
    return (await readViewFacts(page, { resampleMs })).page;
  } finally {
    await close();
  }
};

describe("view-facts: title and language", () => {
  it("reads the title, collapsed, and scrubs it", async () => {
    expect((await factsOf(`<!doctype html><html lang="en"><title>  Sign   up </title><p>Hi</p>`)).title).toBe("Sign up");
    const scrubbed = await factsOf(`<!doctype html><html lang="en"><title>Welcome back, sam@example.com</title><p>Hi</p>`);
    expect(scrubbed.title).toBe("Welcome back, [email]");
  });

  it("tells a page with no <title> from one with an empty <title>", async () => {
    expect(await factsOf(`<!doctype html><html lang="en"><p>Hi</p>`)).toMatchObject({ title: "", hasTitleElement: false });
    expect(await factsOf(`<!doctype html><html lang="en"><title> </title><p>Hi</p>`)).toMatchObject({ title: "", hasTitleElement: true });
  });

  it("reads lang and xml:lang on <html> as written, and null when absent", async () => {
    expect(await factsOf(`<!doctype html><html lang="fr-CA" xml:lang="fr-CA"><title>T</title>`)).toMatchObject({ lang: "fr-CA", xmlLang: "fr-CA" });
    expect(await factsOf(`<!doctype html><html><title>T</title>`)).toMatchObject({ lang: null, xmlLang: null });
    expect(await factsOf(`<!doctype html><html lang=""><title>T</title>`)).toMatchObject({ lang: "" });
    // Page text like the title: scrubbed and cut to 80 characters.
    const odd = await factsOf(`<!doctype html><html lang="sam@example.com ${"x".repeat(200)}" xml:lang="${"y".repeat(200)}"><title>T</title>`);
    expect(odd.lang).not.toContain("sam@example.com");
    expect(odd.lang!.length).toBeLessThanOrEqual(80);
    expect(odd.xmlLang).toBe("y".repeat(80));
  });
});

describe("view-facts: in-page links", () => {
  it("lists in-page links with their place among the links and whether their target exists", async () => {
    const facts = await factsOf(`<!doctype html><html lang="en"><title>T</title>
      <a href="#main">Skip to content</a><a href="/about">About</a><a href="#nowhere">Jump</a><a href="#named">Named</a>
      <main id="main"><a name="named"></a><p>Hi</p></main>`);
    expect(facts.linkCount).toBe(4);
    expect(facts.skipLinks).toEqual([
      { text: "Skip to content", fragment: "main", targetExists: true, linkIndex: 0 },
      { text: "Jump", fragment: "nowhere", targetExists: false, linkIndex: 2 },
      { text: "Named", fragment: "named", targetExists: true, linkIndex: 3 },
    ]);
  });
});

describe("view-facts: media", () => {
  const AUDIO = (attributes: string) => `<!doctype html><html lang="en"><title>T</title><audio ${attributes} src="${ORIGIN}/tone.wav?token=s3cr3t-value-in-the-url&user=sam%40example.com"></audio><p>Hi</p>`;

  it("reads playing sound twice, with the second read after the wait", async () => {
    const [media] = (await factsOf(AUDIO("autoplay"), playing)).media;
    expect(media).toMatchObject({ tag: "audio", autoplay: true, paused: false, muted: false, loop: false, controls: false, duration: 5, stream: false });
    expect(media!.later).toMatchObject({ paused: false, muted: false });
    expect(media!.later!.currentTime).toBeGreaterThan(media!.currentTime);
    // The time played in total, from the ranges it played: it grows between the reads.
    expect(media!.played).toBeGreaterThanOrEqual(0);
    expect(media!.later!.played).toBeGreaterThan(media!.played);
    expect(media!.later!.played).toBeLessThanOrEqual(media!.later!.currentTime + 0.1);
  });

  it("doesn't wait for muted or paused media, and records a blocked autoplay as paused at 0", async () => {
    const [muted] = (await factsOf(AUDIO("autoplay muted loop"), playing)).media;
    expect(muted).toMatchObject({ muted: true, loop: true });
    expect(muted!.later).toBeUndefined();
    const [blocked] = (await factsOf(AUDIO("autoplay controls"))).media;
    expect(blocked).toMatchObject({ autoplay: true, paused: true, currentTime: 0, controls: true });
    expect(blocked!.later).toBeUndefined();
  });

  it("never holds the media source, its query or a credential", async () => {
    const facts = await factsOf(AUDIO("autoplay"), playing);
    expect(JSON.stringify(facts)).not.toMatch(/tone\.wav|token|s3cr3t|example\.com|facts\.test/);
  });
});

describe("observeViewFacts", () => {
  it("records the view and its reading stream with the facts, sends no input and changes nothing", async () => {
    const { page, close } = await open(browser, `<!doctype html><html lang="en"><title>T</title><main><input aria-label="Name" value="kept"><button>Go</button></main>`);
    try {
      await page.focus("input");
      const before = await page.evaluate(() => [document.activeElement?.tagName, scrollX, scrollY, (document.querySelector("input") as HTMLInputElement).value, document.documentElement.outerHTML]);
      const { observation } = await observeViewFacts(page, contextFor("observe"));
      expect(observation.browser.facts?.page).toMatchObject({ title: "T", lang: "en", media: [], skipLinks: [] });
      expect(observation.browser.reading?.items.length).toBeGreaterThan(0);
      expect(observation.browser.probes).toEqual([]);
      expect(observation.browser.evidence.map((ref) => ref.kind)).toEqual(["tree_diff", "reading_stream"]);
      expect(observation.context.action).toBeUndefined();
      expect(await page.evaluate(() => [document.activeElement?.tagName, scrollX, scrollY, (document.querySelector("input") as HTMLInputElement).value, document.documentElement.outerHTML])).toEqual(before);
    } finally {
      await close();
    }
  });
});
