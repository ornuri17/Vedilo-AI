// The pointer-cancel probe (decision #196, 2.5.2) on pages built in the test, one condition per page.
// Each page logs every pointer event it gets, with isTrusted, in sessionStorage, which a load of the
// same URL keeps: the test reads that log itself, to see what was pressed and that no event came
// from a page script, and reads the page's own state to see that the probe put it back.

import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Environment } from "@vedilo/shared";
import { captureTree, changePlaces, changesOf, MemoryEvidenceStore, observePointerCancel, placeState, pointerCancelProbe, pointerTargets, shownAlone, type ObserveContext } from "../src/index.ts";
import { cdpSession } from "../src/cdp.ts";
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

/**
 * Slows the probe down on `page`, as load does: each pointer move and release waits the next delay
 * of `cycle` once it is made, and each read of the tree waits the next one before it reads, or, with
 * `readThenWait`, once it has read (as when the probe's own work on the tree is slow). The input is
 * still the browser's: the wrapper only waits around page.mouse.
 */
async function slowDown(page: Page, cycle: readonly number[], readThenWait = false) {
  let next = 0;
  const wait = () => new Promise((resolve) => setTimeout(resolve, cycle[next++ % cycle.length]));
  const { mouse } = page;
  const move = mouse.move.bind(mouse);
  const up = mouse.up.bind(mouse);
  mouse.move = async (...args) => { await move(...args); await wait(); };
  mouse.up = async (...args) => { await up(...args); await wait(); };
  const cdp = await cdpSession(page);
  const send = cdp.send.bind(cdp) as (method: string, params?: object) => Promise<unknown>;
  (cdp as { send: typeof send }).send = async (method, params) => {
    if (method !== "Accessibility.getFullAXTree") return send(method, params);
    if (!readThenWait) await wait();
    const result = await send(method, params);
    if (readThenWait) await wait();
    return result;
  };
}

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

/** Each target's [name, onPress, afterRelease, repeated]. */
const facts = (run: Awaited<ReturnType<typeof probe>>["run"]) => run.result.targets.map((target) => [target.name, target.onPress, target.afterRelease, target.repeated]);
const KEPT = [["content"], ["content"], true];

describe("what hovering does, or the page by itself, isn't the press's", () => {
  // Menus that open a delay after the pointer enters and close a delay after it leaves, on links
  // (which a press drags, so the page sees no leave until the pointer moves again after the release)
  // and buttons, CSS :hover menus with a transition delay, and tooltips. Each page also has controls
  // that do act on mousedown, under the same hover, which stay reported.
  const OPEN = [150, 200, 250, 300, 500];
  const CLOSE = [0, 200, 400, 600];
  // A menu with `pin` opens on mousedown and stays open: the press keeps it, where the hover closes it.
  const menu = (tag: "a" | "button", open: number, close: number, index: number, down = false, pin = false) => {
    const attributes = tag === "a" ? `href="/p${index}"` : `type="button"`;
    const press = down ? ` onmousedown="${say(`Pressed ${index}`)}"` : "";
    return `<div class="m" data-open="${open}" data-close="${close}"${pin ? " data-pin" : ""}><${tag} id="t${index}" ${attributes}${press}>Item ${index} ${open}/${close}</${tag}><div class="s" hidden>Submenu ${index}</div></div>`;
  };
  const MENUS = `<style>.m{position:relative;height:26px;width:240px}.s{position:absolute;left:300px;top:0}</style>`;
  const MENU_SCRIPT = `<script>for (const m of document.querySelectorAll(".m")) {
    let timer, pinned = false; const s = m.querySelector(".s");
    m.addEventListener("mouseenter", () => { clearTimeout(timer); timer = setTimeout(() => { s.hidden = false; }, Number(m.dataset.open)); });
    m.addEventListener("mouseleave", () => { clearTimeout(timer); timer = setTimeout(() => { if (!pinned) s.hidden = true; }, Number(m.dataset.close)); });
    m.addEventListener("mousedown", () => { if (m.hasAttribute("data-pin")) { pinned = true; s.hidden = false; } });
  }</script>`;
  const pairs = OPEN.flatMap((open) => CLOSE.map((close) => [open, close] as const));

  it("passes hover menus on links and buttons for each open and close delay, and still reports a press on mousedown", { timeout: 600_000 }, async () => {
    const links = `${MENUS}${pairs.map(([open, close], index) => menu("a", open, close, index)).join("")}${menu("a", 250, 400, 90, true)}${MENU_SCRIPT}`;
    const buttons = `${MENUS}${pairs.map(([open, close], index) => menu("button", open, close, index)).join("")}${menu("button", 250, 400, 90, true)}${MENU_SCRIPT}`;
    const runs = await Promise.all([links, buttons].map((body) => withPage(body, async (page) => {
      await page.waitForTimeout(1500);
      return probe(page, "main", "", { maxTargets: 30 });
    })));
    for (const { run, status } of runs) {
      // A pass is a press that kept nothing once the pointer was off and released.
      expect(facts(run).map(([name, , afterRelease]) => [name, afterRelease])).toEqual([
        ...pairs.map(([open, close], index) => [`Item ${index} ${open}/${close}`, []]),
        ["Item 90 250/400", ["content"]],
      ]);
      expect(facts(run).at(-1)).toEqual(["Item 90 250/400", ...KEPT]);
      expect(run.notBack).toEqual([]);
      expect(status).toBe("Ready");
    }
  });

  it("passes hover menus however long the moves and captures take, and still reports menus a press pins open: the press and its control time from the leave the page saw (#262)", { timeout: 900_000 }, async () => {
    // Load, made deterministic: each pointer move or release waits, after it is made, and each tree
    // read waits before it reads, the next delay of a cycle. The cycles differ, so the press and its
    // control drift by different amounts after the leave, as on a busy CI machine.
    const CYCLES = [[60], [0, 250, 0, 0, 120, 40], [180, 0, 90, 0, 320]];
    // Closes up to 600 ms, and past the late read's first try (decision #262): menus that close after
    // the control's waits and around the times its reads take. Menus a press pins open, whose hover
    // closes after up to 1.5 s, stay reported.
    const hover = [
      ...[150, 250, 500].flatMap((open) => [0, 400, 600].map((close) => [open, close] as const)),
      ...[150, 700].flatMap((open) => [700, 800, 900, 1000, 1200].map((close) => [open, close] as const)),
    ];
    const PINNED = [0, 400, 800, 1200, 1500];
    const body = (tag: "a" | "button") => `${MENUS}${hover.map(([open, close], index) => menu(tag, open, close, index)).join("")}${PINNED.map((close, index) => menu(tag, 150, close, 70 + index, false, true)).join("")}${menu(tag, 250, 400, 90, true)}${MENU_SCRIPT}`;
    const cases = CYCLES.flatMap((cycle) => (["a", "button"] as const).map((tag) => ({ cycle, tag })));
    const runs = await Promise.all(cases.map(({ cycle, tag }) => withPage(body(tag), async (page) => {
      await page.waitForTimeout(1500);
      await slowDown(page, cycle);
      return { label: `${tag} ${cycle.join(",")}`, ...(await probe(page, "main", "", { maxTargets: 30 })) };
    })));
    const expected = [
      ...hover.map(([open, close], index) => [`Item ${index} ${open}/${close}`, []]),
      ...PINNED.map((close, index) => [`Item ${70 + index} 150/${close}`, ["content"]]),
      ["Item 90 250/400", ["content"]],
    ];
    expect(runs.map(({ label, run }) => [label, facts(run).map(([name, , afterRelease]) => [name, afterRelease])])).toEqual(cases.map(({ cycle, tag }) => [`${tag} ${cycle.join(",")}`, expected]));
    for (const { run, status } of runs) {
      expect(facts(run).at(-1)).toEqual(["Item 90 250/400", ...KEPT]);
      expect(run.notBack).toEqual([]);
      expect(status).toBe("Ready");
    }
  });

  it("still reports menus a press pins open, and passes hover menus, when every read of the tree takes 650 ms (#262)", { timeout: 900_000 }, async () => {
    // As on CI's runners: a read this long, which reads the page at its start, can start before the
    // hover's close and end after it, so the reads around the press's late read can't say what the
    // hover showed then. The probe presses again,
    // read late once the control's state had settled (lateAlone).
    const hover = [[150, 400], [150, 1200]] as const;
    const PINNED = [0, 400, 800, 1200, 1500];
    const body = (tag: "a" | "button") => `${MENUS}${hover.map(([open, close], index) => menu(tag, open, close, index)).join("")}${PINNED.map((close, index) => menu(tag, 150, close, 70 + index, false, true)).join("")}${menu(tag, 250, 400, 90, true)}${MENU_SCRIPT}`;
    const runs = await Promise.all((["a", "button"] as const).map((tag) => withPage(body(tag), async (page) => {
      await page.waitForTimeout(1500);
      await slowDown(page, [650], true);
      return { tag, ...(await probe(page, "main", "", { maxTargets: 30 })) };
    })));
    const expected = [
      ...hover.map(([open, close], index) => [`Item ${index} ${open}/${close}`, []]),
      ...PINNED.map((close, index) => [`Item ${70 + index} 150/${close}`, ["content"]]),
      ["Item 90 250/400", ["content"]],
    ];
    expect(runs.map(({ tag, run }) => [tag, facts(run).map(([name, , afterRelease]) => [name, afterRelease])])).toEqual(["a", "button"].map((tag) => [tag, expected]));
    for (const { run, status } of runs) {
      expect(facts(run).at(-1)).toEqual(["Item 90 250/400", ...KEPT]);
      expect(run.notBack).toEqual([]);
      expect(status).toBe("Ready");
    }
  });

  it("passes CSS :hover menus with a transition delay and tooltips on their own delays, and still reports a press on mousedown", { timeout: 300_000 }, async () => {
    const css = (index: number, show: number, hide: number, tag: "a" | "button") =>
      `<div class="c" style="--show:${show}ms;--hide:${hide}ms"><${tag} id="c${index}" ${tag === "a" ? `href="/c${index}"` : `type="button"`}>CSS ${index}</${tag}><div class="cs">Panel ${index}</div></div>`;
    const tooltip = (index: number, open: number, close: number, down = false) =>
      `<div class="tt" data-open="${open}" data-close="${close}"><button id="h${index}" type="button" aria-describedby="tip${index}"${down ? ` onmousedown="${say(`Pressed ${index}`)}"` : ""}>Tip ${index}</button><span id="tip${index}" role="tooltip" hidden>Tip text ${index}</span></div>`;
    const body = `<style>.c,.tt{position:relative;height:26px;width:240px}.cs{position:absolute;left:300px;top:0;visibility:hidden;transition:visibility 0s var(--hide)}
      .c:hover .cs{visibility:visible;transition-delay:var(--show)} [role=tooltip]{position:absolute;left:300px;top:0}</style>
      ${css(1, 150, 300, "a")}${css(2, 150, 300, "button")}${css(3, 300, 600, "a")}${css(4, 300, 600, "button")}
      ${tooltip(5, 300, 300)}${tooltip(6, 150, 400)}${tooltip(7, 500, 600)}${tooltip(8, 300, 300, true)}
      <script>for (const t of document.querySelectorAll(".tt")) {
        let timer; const tip = t.querySelector("[role=tooltip]");
        t.addEventListener("mouseenter", () => { clearTimeout(timer); timer = setTimeout(() => { tip.hidden = false; }, Number(t.dataset.open)); });
        t.addEventListener("mouseleave", () => { clearTimeout(timer); timer = setTimeout(() => { tip.hidden = true; }, Number(t.dataset.close)); });
      }</script>`;
    await withPage(body, async (page) => {
      await page.waitForTimeout(1500);
      const { run } = await probe(page);
      expect(facts(run).map(([name, , afterRelease]) => [name, afterRelease])).toEqual([
        ["CSS 1", []], ["CSS 2", []], ["CSS 3", []], ["CSS 4", []], ["Tip 5", []], ["Tip 6", []], ["Tip 7", []], ["Tip 8", ["content"]],
      ]);
      expect(facts(run)[7]).toEqual(["Tip 8", ...KEPT]);
      expect(run.notBack).toEqual([]);
    });
  });

  it("still counts a press that leaves, where the hover also changes the page, what the hover doesn't", { timeout: 300_000 }, async () => {
    // Hint: hovering writes a hint into a status, leaving puts "Ready" back if the hint is still there,
    // and mousedown writes "Sent". Pin: hovering opens a menu after 200 ms, leaving closes it, and
    // mousedown pins it open and sets aria-expanded. Pin late: hovering opens it after 200 ms with
    // aria-expanded, leaving closes it 400 ms later unless mousedown pinned it, so that a press looks
    // like the hover until the hover's close.
    const body = `<p id="hint" role="status">Ready</p>
      <div class="p" id="hintbox"><button id="send" type="button">Send</button></div>
      <div class="p" id="pinbox"><button id="pin" type="button" aria-expanded="false">Pin</button><div class="s" hidden>Pinned menu</div></div>
      <div class="p" id="latebox"><button id="late" type="button" aria-expanded="false">Pin late</button><div class="s" hidden>Late menu</div></div>
      <style>.p{position:relative;height:26px;width:240px}.s{position:absolute;left:300px;top:0}</style>
      <script>
        const hint = document.getElementById("hint"), send = document.getElementById("send");
        send.addEventListener("mouseenter", () => { hint.textContent = "Press to send"; });
        send.addEventListener("mouseleave", () => { if (hint.textContent === "Press to send") hint.textContent = "Ready"; });
        send.addEventListener("mousedown", () => { hint.textContent = "Sent"; });
        const menu = (box, opens, closeAfter, expandOnHover) => {
          const button = box.querySelector("button"), sub = box.querySelector(".s");
          let timer, pinned = false;
          box.addEventListener("mouseenter", () => { clearTimeout(timer); timer = setTimeout(() => { sub.hidden = false; if (expandOnHover) button.setAttribute("aria-expanded", "true"); }, opens); });
          box.addEventListener("mouseleave", () => { clearTimeout(timer); timer = setTimeout(() => { if (!pinned) { sub.hidden = true; button.setAttribute("aria-expanded", "false"); } }, closeAfter); });
          button.addEventListener("mousedown", () => { pinned = true; sub.hidden = false; button.setAttribute("aria-expanded", "true"); });
        };
        menu(document.getElementById("pinbox"), 200, 0, false);
        menu(document.getElementById("latebox"), 200, 400, true);
      </script>`;
    await withPage(body, async (page) => {
      await page.waitForTimeout(1500);
      const { run } = await probe(page);
      const [send, pin, late] = facts(run);
      expect(send).toEqual(["Send", ...KEPT]);
      expect(pin).toEqual(["Pin", ...KEPT]);
      // Up to the hover's close the press looks like the hover, so what it did on the press can't be
      // told apart; what it left after the release can, so it is never a pass.
      expect(late![0]).toBe("Pin late");
      expect(late![2]).toEqual(["content"]);
      expect(run.notBack).toEqual([]);
    });
  });

  it("isn't misled by a banner or a toast a timer shows after load, whatever its delay and the page's age at the start", { timeout: 600_000 }, async () => {
    // Send acts on mousedown; Save and Help act on click. The page is reloaded after Send, so Save and
    // Help are pressed on a page a few seconds old, as its own timers run.
    const controls = `<button id="send" type="button" onmousedown="${say("Sent")}">Send</button> <button id="save" type="button" onclick="${say("Saved")}">Save</button> <button id="help" type="button" onclick="${say("Help")}">Help</button>`;
    const banner = (delay: number) => `<script>setTimeout(() => { const p = document.createElement("p"); p.textContent = "We use cookies"; document.body.append(p); }, ${delay});</script>`;
    const toast = (delay: number) => `<div id="toast" hidden>Welcome back</div><script>setTimeout(() => { document.getElementById("toast").hidden = false; }, ${delay}); setTimeout(() => { document.getElementById("toast").hidden = true; }, ${delay + 2500});</script>`;
    const cases = [0, 150, 300, 450, 600, 900, 1200, 1500].flatMap((delay, index) => [
      { label: `banner ${delay}`, body: `${controls}${banner(delay)}`, startAfter: index % 2 === 0 ? 0 : 2000 },
      { label: `toast ${delay}`, body: `${controls}${toast(delay)}`, startAfter: index % 2 === 0 ? 2000 : 0 },
    ]);
    const queue = [...cases];
    const outcomes: [string, unknown, string[]][] = [];
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { label, body, startAfter } = next;
        await withPage(body, async (page) => {
          if (startAfter) await page.waitForTimeout(startAfter);
          const { run } = await probe(page);
          outcomes.push([label, facts(run), run.notBack]);
        });
      }
    }));
    const expected = [["Send", ...KEPT], ["Save", [], [], undefined], ["Help", [], [], undefined]];
    expect(outcomes.sort(([a], [b]) => a.localeCompare(b))).toEqual(cases.map(({ label }) => [label, expected, []]).sort(([a], [b]) => String(a).localeCompare(String(b))));
  });

  it("finds the content not back when a reload doesn't undo what a press did: state kept outside the page", async () => {
    const body = `<p id="cart">Cart: 0</p><button id="add" type="button" onmousedown="sessionStorage.setItem('cart', String(Number(sessionStorage.getItem('cart') || 0) + 1)); document.getElementById('cart').textContent = 'Cart: ' + sessionStorage.getItem('cart')">Add</button>
      <script>document.getElementById("cart").textContent = "Cart: " + (sessionStorage.getItem("cart") || 0);</script>`;
    await withPage(body, async (page) => {
      const { run } = await probe(page, "button", "Add");
      // The reload didn't bring the page back, so no control or second press on it can clear the press.
      expect(facts(run)).toEqual([["Add", ["content"], ["content"], false]]);
      expect(run.notBack).toEqual(["the page's content"]);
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

  it("matches a place by its own content: what a hover shows there, not what a press writes there", async () => {
    const body = `<p id="hint" role="status">Ready</p><div id="box"><p>Menu</p></div><p id="clock">0</p>`;
    await withPage(body, async (page) => {
      const read = async () => (await captureTree(page)).snapshot;
      const write = (id: string, text: string) => page.evaluate(([where, what]) => { document.getElementById(where!)!.textContent = what!; }, [id, text]);
      const start = await read();
      await write("hint", "Press to send");
      const hovered = await read();
      const [hint = "", ...others] = changePlaces(start, hovered);
      expect(others).toEqual([]);
      await write("hint", "Sent");
      await write("clock", "1");
      const sent = await read();
      const clock = [...changePlaces(hovered, sent)].find((place) => place !== hint)!;
      const mask = new Set([hint, clock]);
      expect(placeState(sent, hint, mask)).not.toBe(placeState(hovered, hint, mask));
      expect(shownAlone(hint, sent, [start, hovered], mask)).toBe(false);
      expect(shownAlone(hint, hovered, [start, hovered], mask)).toBe(true);
      // The clock's place, masked inside the root's content, doesn't tell the root apart.
      expect(placeState(sent, sent.rootKey, mask)).toBe(placeState(hovered, sent.rootKey, mask));
      expect(placeState(sent, "no-such-key", mask)).toBe("absent");
    });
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
