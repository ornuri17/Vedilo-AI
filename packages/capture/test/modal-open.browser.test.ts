// Whether a modal dialog the page opened since the watch started is open, wherever focus is
// (round 3 of the review of PR 302). The tab walk ends inconclusive when one is: the page behind it
// is inert, so the walk couldn't reach the controls there. inNewModal() asks only where focus is,
// so a modal left open with focus on the document escaped it.

import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { watchContext } from "../src/index.ts";
import { launch, openHtml } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const FIELDS = `<input type="text" aria-label="Name"><input type="text" aria-label="Email">`;
const DIALOG = `<dialog id="news"><p>Join our newsletter</p><button type="button">Close</button></dialog>`;
const BARE = `<dialog id="news"><p>Please wait</p></dialog>`;
const SHADOW = `<div id="host"></div><script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<dialog id="news"><p>Join our newsletter</p><button type="button">Close</button></dialog>';</script>`;
const inShadow = "document.getElementById('host').shadowRoot.getElementById('news')";
const inDocument = "document.getElementById('news')";

describe("the watch's newModalOpen", () => {
  it("is true while a modal dialog the page opened is open, with focus in it, on the document or in no dialog at all", { timeout: 60_000 }, async () => {
    const cases = [
      { name: "focus in the dialog", body: `${FIELDS}${DIALOG}`, dialog: inDocument, after: "", inModal: true },
      { name: "focus on the document", body: `${FIELDS}${DIALOG}`, dialog: inDocument, after: "document.activeElement.blur();", inModal: false },
      { name: "a dialog with nothing to focus, blurred", body: `${FIELDS}${BARE}`, dialog: inDocument, after: "document.activeElement.blur();", inModal: false },
      { name: "in a shadow root, focus in it", body: `${FIELDS}${SHADOW}`, dialog: inShadow, after: "", inModal: true },
      { name: "in a shadow root, focus on the document", body: `${FIELDS}${SHADOW}`, dialog: inShadow, after: `${inShadow}.querySelector('button').blur();`, inModal: false },
    ];
    for (const entry of cases) {
      const { page, close } = await openHtml(browser, entry.body);
      try {
        await page.keyboard.press("Tab");
        const watch = await watchContext(page);
        try {
          expect(await watch.newModalOpen(), `${entry.name}, before`).toBe(false);
          await page.evaluate(`${entry.dialog}.showModal(); ${entry.after}`);
          expect(await watch.inNewModal(), `${entry.name}, inNewModal`).toBe(entry.inModal);
          expect(await watch.newModalOpen(), entry.name).toBe(true);
          await page.evaluate(`${entry.dialog}.close()`);
          expect(await watch.newModalOpen(), `${entry.name}, closed`).toBe(false);
        } finally {
          await watch.stop();
        }
      } finally {
        await close();
      }
    }
  });

  it("is false for a modal dialog that was already open when the watch started, and for one opened with show()", { timeout: 60_000 }, async () => {
    const { page, close } = await openHtml(browser, `${FIELDS}${DIALOG}<dialog id="other"><p>Tip</p></dialog>`);
    try {
      await page.evaluate(`${inDocument}.showModal(); document.activeElement.blur();`);
      const watch = await watchContext(page);
      try {
        expect(await watch.newModalOpen()).toBe(false);
        await page.evaluate("document.getElementById('other').show()");
        expect(await watch.newModalOpen()).toBe(false);
      } finally {
        await watch.stop();
      }
    } finally {
      await close();
    }
  });
});
