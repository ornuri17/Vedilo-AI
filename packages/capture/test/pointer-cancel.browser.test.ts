// The pointer-cancel probe (decision #196, 2.5.2) on pages built in the test, one condition per page.
// Each page logs every pointer event it gets, with isTrusted, in sessionStorage, which a load of the
// same URL keeps: the test reads that log itself, to see what was pressed and that no event came
// from a page script, and reads the page's own state to see that the probe put it back.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@ally-ai/shared";
import { captureTree, changesOf, MemoryEvidenceStore, observePointerCancel, pointerCancelProbe, pointerTargets, type ObserveContext } from "../src/index.ts";
import { keyOf, launch, openHtml, ORIGIN } from "./helpers.ts";

let browser: Browser;
beforeAll(async () => (browser = await launch()));
afterAll(async () => browser?.close());

const VIEWPORT = { width: 1000, height: 700 };
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "pointer-cancel-test", viewport: VIEWPORT, locale: "en-US", timezone: "UTC", featureFlags: [] };
const contextFor = (id: string): ObserveContext => ({ runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence: new MemoryEvidenceStore(`run_${id}`), environment: ENVIRONMENT, steps: 0 });

// Logs each pointer event on an element with an id: "type:id:trusted". In the capture phase, before the page's own handlers.
const LOG = `<script>
  for (const type of ["mousedown", "mouseup", "click", "pointerdown", "pointerup"]) {
    window.addEventListener(type, (event) => {
      const element = event.target instanceof Element ? event.target.closest("[id]") : null;
      if (!element) return;
      const log = JSON.parse(sessionStorage.getItem("log") || "[]");
      log.push(type + ":" + element.id + ":" + event.isTrusted);
      sessionStorage.setItem("log", JSON.stringify(log));
    }, true);
  }
</script>`;
const STATUS = `<p id="status" role="status">Ready</p>`;
const say = (text: string) => `document.getElementById('status').textContent='${text}'`;

async function withPage<T>(body: string, run: (page: Page) => Promise<T>): Promise<T> {
  const { page, close } = await openHtml(browser, `${LOG}<main style="padding:40px">${body}</main>${STATUS}`, VIEWPORT);
  try {
    return await run(page);
  } finally {
    await close();
  }
}

const log = (page: Page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("log") || "[]") as string[]);
const status = (page: Page) => page.evaluate(() => document.getElementById("status")!.textContent);
const mainKey = async (page: Page) => keyOf((await captureTree(page)).snapshot, "main", "");

/** Runs the probe on `role` "`name`" (the main landmark when no name), and returns the run with the page's own state after it. */
async function probe(page: Page, role = "main", name = "", options: Parameters<typeof pointerCancelProbe>[3] = {}) {
  const tree = await captureTree(page);
  const key = role === "main" ? keyOf(tree.snapshot, "main", "") : keyOf(tree.snapshot, role, name);
  const run = await pointerCancelProbe(page, key, tree, options);
  return { run, status: await status(page), url: page.url(), log: await log(page) };
}

describe("what a press does", () => {
  it("reports a button that acts on mousedown, and puts the page back by loading it again", async () => {
    await withPage(`<button id="go" type="button" onmousedown="${say("Sent")}">Send</button>`, async (page) => {
      const { run, status, url, log } = await probe(page, "button", "Send");
      expect(run.result.targets).toEqual([{ key: expect.any(String), role: "button", name: "Send", onPress: ["content"], afterRelease: ["content"], repeated: true, evidence: [] }]);
      expect(run.notBack).toEqual([]);
      expect([status, url]).toEqual(["Ready", `${ORIGIN}/`]);
      // Pressed twice (the second time to see the change again), never clicked: the release was off the button.
      expect(log.filter((entry) => entry.endsWith(":go:true"))).toEqual(["pointerdown:go:true", "mousedown:go:true", "pointerdown:go:true", "mousedown:go:true"]);
    });
  });

  it("finds nothing on a normal click button, and the click never runs", async () => {
    await withPage(`<button id="go" type="button" onclick="${say("Sent")}">Send</button>`, async (page) => {
      const { run, status, log } = await probe(page, "button", "Send");
      expect(run.result.targets.map((target) => [target.onPress, target.afterRelease, target.repeated])).toEqual([[[], [], undefined]]);
      expect(status).toBe("Ready");
      expect(log.some((entry) => entry.startsWith("click:go"))).toBe(false);
      expect(run.notBack).toEqual([]);
    });
  });

  it("sees a press that the release undoes: shown on mousedown, hidden on any mouseup", async () => {
    const body = `<button id="go" type="button" onmousedown="${say("Holding")}">Hold</button><script>document.addEventListener("mouseup", () => { ${say("Ready")}; });</script>`;
    await withPage(body, async (page) => {
      const { run, status } = await probe(page, "button", "Hold");
      expect(run.result.targets.map((target) => [target.onPress, target.afterRelease])).toEqual([[["content"], []]]);
      expect(status).toBe("Ready");
    });
  });

  it("sees a state changed on mousedown with no text: a menu button that opens on press", async () => {
    await withPage(`<button id="go" type="button" aria-expanded="false" onmousedown="this.setAttribute('aria-expanded', this.getAttribute('aria-expanded') === 'true' ? 'false' : 'true')">Menu</button>`, async (page) => {
      const { run } = await probe(page, "button", "Menu");
      expect(run.result.targets.map((target) => [target.onPress, target.afterRelease, target.repeated])).toEqual([[["content"], ["content"], true]]);
      expect(await page.getAttribute("#go", "aria-expanded")).toBe("false");
    });
  });

  it("reports a new document and a popup opened on mousedown, and comes back to the start URL", async () => {
    await withPage(`<a id="next" href="/next" onmousedown="location.href='/next'">Next</a> <button id="pop" type="button" onmousedown="window.open('/popup')">Pop</button>`, async (page) => {
      const { run, url } = await probe(page);
      expect(run.result.targets.map((target) => [target.name, target.onPress, target.afterRelease, target.repeated])).toEqual([
        ["Next", ["new-document"], ["new-document"], true],
        ["Pop", ["new-page"], ["new-page"], true],
      ]);
      expect(url).toBe(`${ORIGIN}/`);
      expect(page.context().pages()).toHaveLength(1);
      expect(run.notBack).toEqual([]);
    });
  });

  it("marks a change that doesn't happen again on the second press as not repeated", async () => {
    // The page acts on the first mousedown only (sessionStorage outlives the reload), as a one-shot timer would.
    await withPage(`<button id="go" type="button" onmousedown="if (!sessionStorage.getItem('once')) { sessionStorage.setItem('once', '1'); ${say("Sent")}; }">Send</button>`, async (page) => {
      const { run } = await probe(page, "button", "Send");
      expect(run.result.targets.map((target) => [target.onPress, target.afterRelease, target.repeated])).toEqual([[["content"], ["content"], false]]);
    });
  });

  it("doesn't take what focus shows for the press's: a tooltip shown while the button has focus", async () => {
    const body = `<button id="go" type="button" aria-describedby="tip" onfocus="document.getElementById('tip').hidden=false" onblur="document.getElementById('tip').hidden=true">Help</button><span id="tip" role="tooltip" hidden>Opens the help centre</span>`;
    await withPage(body, async (page) => {
      const { run } = await probe(page, "button", "Help");
      expect(run.result.targets.map((target) => [target.onPress, target.afterRelease])).toEqual([[[], []]]);
      expect(run.notBack).toEqual([]);
      expect(await page.isHidden("#tip")).toBe(true);
    });
  });

  it("leaves out what the page changes by itself, and says that it did", async () => {
    const body = `<p id="clock">0</p><button id="go" type="button" onclick="${say("Sent")}">Send</button><script>let n = 0; setInterval(() => { document.getElementById("clock").textContent = String(++n); }, 50);</script>`;
    await withPage(body, async (page) => {
      const { run } = await probe(page, "button", "Send");
      expect(run.result.changedAlone).toEqual({ nodes: expect.any(Number), context: false });
      expect(run.result.changedAlone.nodes).toBeGreaterThan(0);
      expect(run.result.targets.map((target) => [target.onPress, target.afterRelease])).toEqual([[[], []]]);
    });
  });
});

describe("which targets are pressed", () => {
  it("presses the controls inside a container, not fields, selects or sliders, and never a skipped one", async () => {
    const body = `<button id="a" type="button">Save</button><a id="b" href="/help">Help</a><label><input id="c" type="checkbox"> Remember me</label>
      <label>Name <input id="d" type="text"></label><select id="e"><option>One</option><option>Two</option></select><input id="f" type="range" aria-label="Volume">
      <div id="g" role="button" tabindex="0">Card</div><button id="h" type="button">Delete account</button>`;
    await withPage(body, async (page) => {
      const tree = await captureTree(page);
      const del = keyOf(tree.snapshot, "button", "Delete account");
      const { run, log } = await probe(page, "main", "", { skip: [del] });
      expect(run.result.targets.map((target) => target.name)).toEqual(["Save", "Help", "Remember me", "Card"]);
      expect(run.result.skipped).toEqual([{ key: del, role: "button", name: "Delete account", reason: "consequence" }]);
      expect(run.result.notTried).toBe(0);
      const pressed = new Set(log.filter((entry) => entry.startsWith("mousedown:")).map((entry) => entry.split(":")[1]));
      expect([...pressed].sort()).toEqual(["a", "b", "c", "g"]);
      expect(await page.isChecked("#c")).toBe(false);
    });
  });

  it("doesn't press inside a frame, and says so", async () => {
    const frame = `<button id="top" type="button">Top</button><iframe title="Inner" srcdoc="<button type='button'>Inner button</button>"></iframe>`;
    await withPage(frame, async (page) => {
      await page.waitForFunction(() => (document.querySelector("iframe") as HTMLIFrameElement).contentDocument?.querySelector("button") !== null);
      const { run } = await probe(page);
      expect(run.result.targets.map((target) => target.name)).toEqual(["Top"]);
      expect(run.result.skipped.map((skip) => [skip.name, skip.reason])).toEqual([["Inner button", "frame"]]);
    });
  });

  it("presses 10 at most and counts the rest", async () => {
    const buttons = Array.from({ length: 12 }, (_, index) => `<button id="b${index}" type="button">Item ${index + 1}</button>`).join(" ");
    await withPage(buttons, async (page) => {
      const { run } = await probe(page);
      expect(run.result.targets).toHaveLength(10);
      expect(run.result.notTried).toBe(2);
    });
  });

  it("takes the outermost control only: a handler on a span inside a button is the button's", () => {
    const snapshot = {
      url: "u", rootKey: "r", focusedKey: "r", order: ["r", "m", "b", "s"],
      nodes: {
        r: { key: "r", role: "RootWebArea", name: "", description: "", children: ["m"], states: {}, relations: { describedBy: [], errorMessage: [], labelledBy: [] }, bounds: { x: 0, y: 0, width: 100, height: 100 } },
        m: { key: "m", role: "main", name: "", description: "", parent: "r", children: ["b"], states: {}, relations: { describedBy: [], errorMessage: [], labelledBy: [] }, bounds: { x: 0, y: 0, width: 100, height: 100 } },
        b: { key: "b", role: "button", name: "Go", description: "", parent: "m", children: ["s"], states: {}, relations: { describedBy: [], errorMessage: [], labelledBy: [] }, bounds: { x: 0, y: 0, width: 50, height: 20 } },
        s: { key: "s", role: "generic", name: "", description: "", parent: "b", children: [], states: {}, relations: { describedBy: [], errorMessage: [], labelledBy: [] }, bounds: { x: 0, y: 0, width: 20, height: 20 }, dom: { tag: "span", attributes: {}, pointerCursor: true, clickSignals: ["own-listener"], fixedOrSticky: false } },
      },
    } as unknown as Parameters<typeof pointerTargets>[0];
    expect(pointerTargets(snapshot, "m")).toEqual(["b"]);
    expect(pointerTargets(snapshot, "b")).toEqual(["b"]);
    expect(pointerTargets(snapshot, "missing")).toEqual([]);
  });

  it("skips a target covered by another element, and one with nowhere to release off it", async () => {
    const body = `<button id="under" type="button" onmousedown="${say("Sent")}">Covered</button><div style="position:fixed;inset:0;background:rgba(0,0,0,0.1)"></div>`;
    await withPage(body, async (page) => {
      const { run, status } = await probe(page, "button", "Covered");
      expect(run.result.targets).toEqual([]);
      expect(run.result.skipped.map((skip) => [skip.name, skip.reason])).toEqual([["Covered", "no-point"]]);
      expect(status).toBe("Ready");
    });
    // A banner fixed over the bottom of the viewport: where scrolling into view leaves the button, it is under the banner.
    const banner = `<div style="height:1500px"></div><button id="low" type="button" onmousedown="${say("Sent")}">Low</button><div style="height:400px"></div>
      <div style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#222"></div>`;
    await withPage(banner, async (page) => {
      const { run } = await probe(page, "button", "Low");
      expect(run.result.targets.map((target) => [target.name, target.onPress])).toEqual([["Low", ["content"]]]);
      expect(run.notBack).toEqual([]);
    });
    const full = `<div onclick="void 0" style="position:fixed;inset:0"><button id="in" type="button" onmousedown="${say("Sent")}">Inside</button></div>`;
    await withPage(full, async (page) => {
      const { run, status } = await probe(page, "button", "Inside");
      expect(run.result.skipped.map((skip) => [skip.name, skip.reason])).toEqual([["Inside", "no-rest-point"]]);
      expect(status).toBe("Ready");
    });
  });
});

describe("the changes a tree and a context watch give", () => {
  it("leaves out the places that change by themselves, and keeps a fixed order", () => {
    expect(changesOf(new Set(), new Set(), undefined)).toEqual([]);
    expect(changesOf(new Set(["clock"]), new Set(["clock"]), undefined)).toEqual([]);
    expect(changesOf(new Set(["clock", "status"]), new Set(["clock"]), { submitted: true, newPages: 1, url: { sameOrigin: true, newDocument: false } })).toEqual(["content", "url", "new-page", "submitted"]);
    // A new document: the tree is another page's, so only the navigation counts.
    expect(changesOf(new Set(["status"]), new Set(), { url: { sameOrigin: true, newDocument: true } })).toEqual(["new-document"]);
  });
});

describe("the plan probe", () => {
  it("records one pointer-cancel result on the page as found, with the snapshots of a press that changed something", async () => {
    await withPage(`<button id="go" type="button" onmousedown="${say("Sent")}">Send</button><button id="ok" type="button">Save</button>`, async (page) => {
      const context = contextFor("plan");
      const tree = await captureTree(page);
      const { observation, tree: after } = await observePointerCancel(page, context, await mainKey(page), tree);
      const [result] = observation.browser.probes;
      expect(result).toMatchObject({ kind: "pointer-cancel", targets: [{ name: "Send", onPress: ["content"] }, { name: "Save", onPress: [] }], skipped: [], notTried: 0 });
      expect(result!.kind === "pointer-cancel" && result.evidence.map((ref) => ref.ref)).toEqual(["run_plan/tree_diff/f-s1-pointer-cancel-1-pressed.json", "run_plan/tree_diff/f-s1-pointer-cancel-1-released.json"]);
      expect(observation.context).toMatchObject({ stepId: "s1", action: { type: "pointer" }, target: { role: "main" } });
      expect(observation.browser.after.nodes[keyOf(observation.browser.after, "status", "")]).toBeDefined();
      expect(await status(page)).toBe("Ready");
      expect(after.snapshot.url).toBe(`${ORIGIN}/`);
      // Every event the page got came from the browser's input, none from a page script.
      expect((await log(page)).every((entry) => entry.endsWith(":true"))).toBe(true);
    });
  });

  it("throws when the page can't be put back: a value typed before the probe is gone after the reload", async () => {
    await withPage(`<label>Note <input id="note" type="text"></label><button id="go" type="button" onmousedown="${say("Sent")}">Send</button>`, async (page) => {
      await page.keyboard.press("Tab");
      await page.keyboard.type("draft");
      const tree = await captureTree(page);
      await expect(observePointerCancel(page, contextFor("back"), keyOf(tree.snapshot, "button", "Send"), tree)).rejects.toThrow(/couldn't put the page back: .*the fields' values/);
    });
  });
});
