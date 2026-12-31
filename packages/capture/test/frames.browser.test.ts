// Frames in capture (decision 0051): same-origin, sandboxed, cross-origin and out-of-process frames
// are read into the snapshot under their element; a frame that can't be read is listed with a
// reason. Pages are built here, never copied from fixtures. The last tests hold the fixtures,
// which have no frame, to byte-identical snapshots against a frozen copy of capture before frames.

import { readFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FIXTURES_DIR, fixturePageIds, lockedPageIds } from "../../shared/test/fixture-pages.ts";
import type { A11ySnapshot } from "@vedilo/shared";
import { captureTree, cutFrameUrl, focusByKeyboard, focusedKey, resolveTarget, scrubSnapshot } from "../src/index.ts";
import { cdpSession } from "../src/cdp.ts";
import { legacyCaptureTree } from "./legacy-snapshot.ts";
import { node } from "./helpers.ts";

const TOP = "https://top.test";
const OTHER = "https://other.test";

interface Served {
  body: string;
  headers?: Record<string, string>;
  /** Never answer: the frame stays on its first blank document. */
  hang?: true;
}

const html = (body: string, title = "Frame page") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

let browser: Browser;
let isolated: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
  isolated = await chromium.launch({ args: ["--site-per-process"] });
});
afterAll(async () => {
  await browser?.close();
  await isolated?.close();
});

/** Opens TOP/ with `pages` served by URL path, on both origins. */
async function open(on: Browser, top: string, pages: Record<string, Served> = {}, waitUntil: "load" | "domcontentloaded" = "load"): Promise<{ page: Page; context: BrowserContext }> {
  const context = await on.newContext({ viewport: { width: 1000, height: 700 } });
  const serve = async (route: import("playwright").Route) => {
    const url = new URL(route.request().url());
    const path = `${url.origin}${url.pathname}`;
    if (path === `${TOP}/`) return route.fulfill({ status: 200, contentType: "text/html", body: html(top, "Top page") });
    const served = pages[path];
    if (!served) return route.fulfill({ status: 404, contentType: "text/plain", body: "not found" });
    if (served.hang) return; // left pending until the context closes
    return route.fulfill({ status: 200, contentType: "text/html", headers: served.headers, body: html(served.body) });
  };
  await context.route(`${TOP}/**`, serve);
  await context.route(`${OTHER}/**`, serve);
  const page = await context.newPage();
  await page.goto(`${TOP}/`, { waitUntil });
  return { page, context };
}

const FORM = `<form aria-label="Pay"><label for="card">Card number</label><input id="card"><button type="button">Pay now</button></form>`;

/**
 * Where #card is in the top page, measured with plain Playwright: the iframe's content box plus the
 * field's box in the frame. (Playwright's boundingBox leaves out the iframe border for an
 * out-of-process frame, so it isn't used.)
 */
async function cardPosition(page: Page): Promise<{ x: number; y: number }> {
  const [outerX, outerY] = await page.evaluate(() => {
    const frame = document.querySelector("iframe")!;
    const box = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    return [box.left + scrollX + frame.clientLeft + parseFloat(style.paddingLeft), box.top + scrollY + frame.clientTop + parseFloat(style.paddingTop)];
  });
  const [innerX, innerY] = await page.frames()[1]!.evaluate(() => {
    const box = document.querySelector("#card")!.getBoundingClientRect();
    return [box.left, box.top];
  });
  return { x: outerX + innerX, y: outerY + innerY };
}

function frameOf(snapshot: A11ySnapshot, title: string) {
  const owner = node(snapshot, "Iframe", title);
  const entry = snapshot.frames?.find((frame) => frame.key === owner.key);
  if (!entry) throw new Error(`no frame entry for ${title}`);
  return { owner, entry };
}

describe("frames in the snapshot", () => {
  it("reads a same-origin frame under its element, with prefixed keys and paths and offset bounds", async () => {
    const top = `<main><h1>Checkout</h1><button>Before</button><div style="height:120px"></div>
      <iframe title="Payment" src="${TOP}/pay" style="border:7px solid;padding:5px;width:400px;height:200px"></iframe><button>After</button></main>`;
    const { page, context } = await open(browser, top, { [`${TOP}/pay`]: { body: `<div style="height:40px"></div>${FORM}` } });
    try {
      const { snapshot } = await captureTree(page);
      const { owner, entry } = frameOf(snapshot, "Payment");
      expect(entry).toEqual({ key: owner.key, url: `${TOP}/pay`, read: true, origin: "same-origin" });

      const field = node(snapshot, "textbox", "Card number");
      expect(field.key.startsWith(`${owner.key}_`)).toBe(true);
      expect(field.treePath).toBe(`${owner.treePath}/form[pay]/textbox[card number]`);
      // The frame's document hangs under its element, and its nodes follow the element in order.
      const root = snapshot.nodes[owner.children.at(-1)!]!;
      expect([root.role, root.parent, root.treePath]).toEqual(["RootWebArea", owner.key, `${owner.treePath}/document`]);
      const at = snapshot.order.indexOf(owner.key);
      expect(snapshot.order[at + 1]).toBe(root.key);
      expect(snapshot.order.indexOf(field.key)).toBeLessThan(snapshot.order.indexOf(node(snapshot, "button", "After").key));

      // Bounds in the top document, measured here with plain Playwright, not capture.
      const box = await cardPosition(page);
      expect(field.bounds!.x).toBeCloseTo(box.x, 0);
      expect(field.bounds!.y).toBeCloseTo(box.y, 0);
      expect(snapshot.focusedKey).toBe(snapshot.rootKey);
    } finally {
      await context.close();
    }
  });

  it("focuses and targets a control inside a frame by keyboard, and types into it", async () => {
    const top = `<button>Before</button><iframe title="Payment" src="${TOP}/pay"></iframe><button>After</button>`;
    const { page, context } = await open(browser, top, { [`${TOP}/pay`]: { body: FORM } });
    try {
      const tree = await captureTree(page);
      const resolution = resolveTarget(tree.snapshot, { role: "textbox", name: "Card number" });
      expect(resolution.ok).toBe(true);
      const key = (resolution as { key: string }).key;
      const attempt = await focusByKeyboard(page, key, tree);
      expect(attempt).toMatchObject({ reached: true, presses: 2 });
      expect(await focusedKey(page, tree)).toBe(key);

      await page.keyboard.type("4111");
      const after = await captureTree(page);
      expect(after.snapshot.focusedKey).toBe(key);
      expect(after.snapshot.nodes[key]!.value).toBe("4111");
      expect(await page.frameLocator("iframe").locator("#card").inputValue()).toBe("4111");

      // On past the frame's last control, and focus is back in the top document.
      await page.keyboard.press("Tab");
      expect(await focusedKey(page, after)).toBe(node(after.snapshot, "button", "Pay now").key);
      await page.keyboard.press("Tab");
      expect(await focusedKey(page, after)).toBe(node(after.snapshot, "button", "After").key);
    } finally {
      await context.close();
    }
  });

  it("reads a sandboxed frame, whose origin is opaque, and a cross-origin one", async () => {
    const top = `<iframe title="Sandboxed" sandbox="" src="${TOP}/pay"></iframe><iframe title="Other site" src="${OTHER}/pay"></iframe>
      <iframe title="Inline" srcdoc="<button>Inline button</button>"></iframe>`;
    const { page, context } = await open(browser, top, { [`${TOP}/pay`]: { body: FORM }, [`${OTHER}/pay`]: { body: `<button>Other button</button>` } });
    try {
      const { snapshot } = await captureTree(page);
      expect(frameOf(snapshot, "Sandboxed").entry).toMatchObject({ read: true, origin: "opaque" });
      expect(frameOf(snapshot, "Other site").entry).toMatchObject({ url: `${OTHER}/pay`, read: true, origin: "cross-origin" });
      expect(frameOf(snapshot, "Inline").entry).toMatchObject({ url: "about:srcdoc", read: true, origin: "same-origin" });
      expect(node(snapshot, "textbox", "Card number").key.startsWith(`${frameOf(snapshot, "Sandboxed").owner.key}_`)).toBe(true);
      node(snapshot, "button", "Other button");
      node(snapshot, "button", "Inline button");
    } finally {
      await context.close();
    }
  });

  it("reads an out-of-process frame through its own session and focuses inside it", async () => {
    const top = `<button>Before</button><iframe title="Other site" src="${OTHER}/pay"></iframe>`;
    const { page, context } = await open(isolated, top, { [`${OTHER}/pay`]: { body: FORM } });
    try {
      expect(page.frames()).toHaveLength(2);
      const tree = await captureTree(page);
      const { owner, entry } = frameOf(tree.snapshot, "Other site");
      expect(entry).toEqual({ key: owner.key, url: `${OTHER}/pay`, read: true, origin: "cross-origin" });
      const field = node(tree.snapshot, "textbox", "Card number");
      const box = await cardPosition(page);
      expect(field.bounds!.x).toBeCloseTo(box.x, 0);
      expect(field.bounds!.y).toBeCloseTo(box.y, 0);
      expect(await focusByKeyboard(page, field.key, tree)).toMatchObject({ reached: true, presses: 2 });
      // Read again on the same page: the frame's session is reused.
      expect((await captureTree(page)).snapshot.focusedKey).toBe(field.key);
    } finally {
      await context.close();
    }
  });

  it("waits for focus that is still on its way into an out-of-process frame, at every level", async () => {
    // Chromium hands focus to an out-of-process frame a moment after Tab, so the top document, or
    // a frame around the one with focus, may still say it holds focus itself. That moment can't be
    // timed from a test, so the first reads of each document are made to say it, as they do then.
    const inline = `<iframe title='Other site' src='${OTHER}/pay'></iframe>`;
    const cases = [
      { name: "the top document", top: `<button>Before</button><iframe title="Other site" src="${OTHER}/pay"></iframe>` },
      { name: "a same-process frame around it", top: `<button>Before</button><iframe title="Inline" srcdoc="${inline}"></iframe>` },
    ];
    for (const { name, top } of cases) {
      const { page, context } = await open(isolated, top, { [`${OTHER}/pay`]: { body: FORM } });
      try {
        await expect.poll(async () => node((await captureTree(page)).snapshot, "textbox", "Card number").key).toBeTruthy();
        const tree = await captureTree(page);
        const field = node(tree.snapshot, "textbox", "Card number");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await expect.poll(() => focusedKey(page, tree)).toBe(field.key);
        // Every document read through the page's session says it holds focus itself, twice.
        const session = await cdpSession(page);
        const send = session.send.bind(session);
        let lagging = 2;
        session.send = (async (method: string, params?: Record<string, unknown>) => {
          const readsFocus = (method === "Runtime.evaluate" && String(params?.expression).includes("activeElement")) || (method === "Runtime.callFunctionOn" && String(params?.functionDeclaration).includes("activeElement"));
          if (readsFocus && lagging > 0) {
            lagging--;
            return { result: { type: "object", subtype: "null", value: null } };
          }
          return send(method as never, params as never);
        }) as typeof session.send;
        try {
          expect(await focusedKey(page, tree), name).toBe(field.key);
          expect(lagging, name).toBe(0);
        } finally {
          session.send = send;
        }
      } finally {
        await context.close();
      }
    }
    // A page with no out-of-process frame takes a document's own word for it at once.
    const { page, context } = await open(isolated, `<button>Only</button><iframe title="Inline" srcdoc="<button>Inline button</button>"></iframe>`);
    try {
      const tree = await captureTree(page);
      const started = Date.now();
      expect(await focusedKey(page, tree)).toBe(tree.snapshot.rootKey);
      expect(Date.now() - started).toBeLessThan(150);
    } finally {
      await context.close();
    }
  });

  it("lists a frame it can't read, with a reason, and never drops it", async () => {
    const top = `<iframe title="Refused" src="${OTHER}/refused"></iframe><iframe title="Waiting" src="${OTHER}/slow"></iframe>
      <iframe title="Hidden" style="display:none" src="${TOP}/pay"></iframe><button>Page button</button>`;
    const pages: Record<string, Served> = {
      [`${OTHER}/refused`]: { body: `<button>Refused button</button>`, headers: { "x-frame-options": "DENY" } },
      [`${OTHER}/slow`]: { body: "", hang: true },
      [`${TOP}/pay`]: { body: FORM },
    };
    for (const on of [browser, isolated]) {
      const { page, context } = await open(on, top, pages, "domcontentloaded");
      try {
        // The refusal arrives with the response; until then the frame is still waiting for its page.
        await expect.poll(async () => frameOf((await captureTree(page)).snapshot, "Refused").entry.reason).toBe("load-failed");
        const { snapshot } = await captureTree(page);
        expect(frameOf(snapshot, "Refused").entry).toEqual({ key: frameOf(snapshot, "Refused").owner.key, url: `${OTHER}/refused`, read: false, reason: "load-failed" });
        expect(frameOf(snapshot, "Waiting").entry).toMatchObject({ url: `${OTHER}/slow`, read: false, reason: "not-loaded" });
        expect(snapshot.frames).toContainEqual({ url: `${TOP}/pay`, read: false, reason: "hidden" });
        expect(snapshot.frames).toHaveLength(3);
        expect(Object.values(snapshot.nodes).some((entry) => entry.name === "Refused button" || entry.name === "Card number")).toBe(false);
        node(snapshot, "button", "Page button");
      } finally {
        await context.close();
      }
    }
  });

  it("cuts frame URLs to origin and path and scrubs them, so no credential reaches the snapshot", async () => {
    const secret = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxIn0", "c2lnbmF0dXJl"].join("."); // a made-up JWT
    const top = `<iframe title="Tracked" src="${OTHER}/u/someone@example.com/${secret}?session=abc123456789&email=someone@example.com#otp=123456"></iframe>`;
    const { page, context } = await open(browser, top, { [`${OTHER}/u/someone@example.com/${secret}`]: { body: `<p>Hello</p>` } });
    try {
      const snapshot = scrubSnapshot((await captureTree(page)).snapshot);
      const { entry } = frameOf(snapshot, "Tracked");
      expect(entry.url).toBe(`${OTHER}/u/[email]/[token]`);
      const written = JSON.stringify(snapshot.frames);
      for (const leak of ["someone@example.com", "someone%40example.com", secret, "abc123456789", "session=", "123456"]) expect(written).not.toContain(leak);
    } finally {
      await context.close();
    }
    expect(cutFrameUrl("https://user:pass@site.test/path?q=1#f")).toBe("https://site.test/path");
    expect(cutFrameUrl("data:text/html,<p>secret</p>")).toBe("data:");
    expect(cutFrameUrl("javascript:alert(1)")).toBe("javascript:");
    expect(cutFrameUrl("not a url")).toBe("[unreadable url]");
  });
});

describe("the fixtures, none of which has a frame", () => {
  const fixturesDir = FIXTURES_DIR;
  // The pages with no frame, which capture must read as it did before frames. fx-34 and fx-35 put
  // their form in a frame (issue #146), so their snapshots are meant to differ.
  const ids = fixturePageIds().filter((name) => !readFileSync(`${fixturesDir}${name}/index.html`, "utf8").includes("<iframe"));
  const withoutTime = (snapshot: A11ySnapshot) => JSON.stringify({ ...snapshot, takenAt: "" });

  // One test per benchmark size, each in its own context with its own limit: both sizes in one
  // test took 33-36 s in full-suite runs and went over vitest's 60 s limit on a slower runner. Alone,
  // each size takes about 4 s; 180 s leaves room for a runner far more than 3x slower (issue #244).
  const PER_SIZE_LIMIT_MS = 180_000;

  it("include every locked page that has no frame", () => {
    expect(ids).toEqual(expect.arrayContaining(lockedPageIds().filter((id) => id !== "fx-34" && id !== "fx-35")));
  });

  it.each([
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
  ])("give snapshots byte-identical to capture before frames at $width x $height", async (viewport) => {
    const context = await browser.newContext({ viewport });
    try {
      for (const id of ids) {
        const body = readFileSync(`${fixturesDir}${id}/index.html`, "utf8");
        const page = await context.newPage();
        await page.route("https://fixtures.test/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body }));
        await page.goto(`https://fixtures.test/${id}/index.html`);
        const before = await legacyCaptureTree(page);
        const now = await captureTree(page);
        expect(withoutTime(now.snapshot), id).toBe(withoutTime(before.snapshot));
        expect(now.frames, id).toBeUndefined();
        expect([...now.keyForBackendId], id).toEqual([...before.keyForBackendId]);
        await page.close();
      }
    } finally {
      await context.close();
    }
  }, PER_SIZE_LIMIT_MS);
});
