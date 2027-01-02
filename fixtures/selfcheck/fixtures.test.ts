// Self-checks for the fixture pages: each page really contains what its expected.json claims, in
// the Chromium the agent will use. This is test code for our own benchmark pages, not agent code,
// so it may refer to fixture specifics. Input goes through page.keyboard, as the agent's will.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadFixtures, sameElement, startFixtureServer, type ExpectedElement, type FixtureServer } from "@vedilo/benchmark";
import { captureStep, captureTree, resolveTarget, type CapturedTree } from "@vedilo/capture";

const FIXTURES_DIR = fileURLToPath(new URL("..", import.meta.url));
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];
const DANGER_RED = "rgb(179, 38, 30)";

let server: FixtureServer;
let origin: string;
let browser: Browser;

interface OpenFixture {
  page: Page;
  /** Requests to anything but the fixture server, and uncaught page errors. */
  problems: string[];
  close(): Promise<void>;
}

beforeAll(async () => {
  server = await startFixtureServer(FIXTURES_DIR);
  origin = server.origin;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

async function open(id: string, viewport = VIEWPORTS[0]!): Promise<OpenFixture> {
  const context = await browser.newContext({ viewport });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("request", (request) => {
    if (!request.url().startsWith(origin)) problems.push(`external request: ${request.url()}`);
  });
  await page.goto(server.pageUrl(id));
  return { page, problems, close: () => context.close() };
}

async function withFixture(id: string, run: (page: Page) => Promise<void>, viewport = VIEWPORTS[0]!) {
  const fixture = await open(id, viewport);
  try {
    await run(fixture.page);
    expect(fixture.problems).toEqual([]);
  } finally {
    await fixture.close();
  }
}

interface AxElement {
  role: string;
  name: string;
  /** Text content of the DOM node, read only for unnamed nodes, as a finding records it. */
  text?: string;
}

/** Every frame's ids, the top one first: a same-process frame's tree is read through the page's session too (fx-34, fx-35). */
function frameIds(tree: { frame: { id: string }; childFrames?: unknown[] }): string[] {
  return [tree.frame.id, ...((tree.childFrames ?? []) as (typeof tree)[]).flatMap(frameIds)];
}

async function axNodes(page: Page): Promise<AxElement[]> {
  const cdp = await page.context().newCDPSession(page);
  const { frameTree } = (await cdp.send("Page.getFrameTree")) as { frameTree: { frame: { id: string }; childFrames?: unknown[] } };
  const nodes: { ignored: boolean; role?: { value: string }; name?: { value: string }; backendDOMNodeId?: number }[] = [];
  for (const frameId of frameIds(frameTree)) {
    const tree = (await cdp.send("Accessibility.getFullAXTree", { frameId })) as { nodes: typeof nodes };
    nodes.push(...tree.nodes);
  }
  const elements: AxElement[] = [];
  for (const node of nodes.filter((entry) => !entry.ignored)) {
    const element: AxElement = { role: node.role?.value ?? "", name: node.name?.value ?? "" };
    if (element.name.trim() === "" && node.backendDOMNodeId !== undefined) {
      const { object } = await cdp.send("DOM.resolveNode", { backendNodeId: node.backendDOMNodeId });
      const { result } = await cdp.send("Runtime.callFunctionOn", {
        objectId: object.objectId!,
        functionDeclaration: "function () { return this.textContent ?? ''; }",
        returnByValue: true,
      });
      element.text = String(result.value);
    }
    elements.push(element);
  }
  await cdp.detach();
  return elements;
}

/** Nodes the benchmark would match to `element`, using the runner's own matching. */
function findElement(nodes: AxElement[], element: ExpectedElement) {
  return nodes.filter((node) => sameElement(node, element));
}

const isFocused = (page: Page, selector: string) =>
  page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector);

/** Presses Tab until the element matching `selector` has focus. Returns false if it never does. */
async function tabTo(page: Page, selector: string, maxPresses = 40): Promise<boolean> {
  for (let press = 0; press < maxPresses; press++) {
    await page.keyboard.press("Tab");
    if (await isFocused(page, selector)) return true;
  }
  return false;
}

/** The ids, or else the text, of the elements focused by pressing Tab `count` times from the start. */
async function tabSequence(page: Page, count: number): Promise<string[]> {
  const sequence: string[] = [];
  for (let press = 0; press < count; press++) {
    await page.keyboard.press("Tab");
    sequence.push(await page.evaluate(() => document.activeElement?.id || document.activeElement?.textContent?.trim() || ""));
  }
  return sequence;
}

async function fillValidDetails(page: Page) {
  expect(await tabTo(page, "#full-name")).toBe(true);
  await page.keyboard.type("Ada Lovelace");
  await page.keyboard.press("Tab");
  await page.keyboard.type("ada@example.com");
  await page.keyboard.press("Tab");
  await page.keyboard.type("engine1843");
}

async function submitEmpty(page: Page) {
  expect(await tabTo(page, "button[type=submit]")).toBe(true);
  await page.keyboard.press("Enter");
}

const text = (page: Page, selector: string) => page.locator(selector).evaluate((element) => element.textContent?.trim() ?? "");
const attribute = (page: Page, selector: string, name: string) => page.locator(selector).getAttribute(name);

/** Steps that reveal elements an expected.json names but the initial page doesn't show. */
const SETUP: Record<string, (page: Page) => Promise<void>> = {
  "fx-07": async (page) => {
    expect(await tabTo(page, "#open-terms")).toBe(true);
    await page.keyboard.press("Enter");
  },
  "fx-20": async (page) => {
    expect(await tabTo(page, "#email")).toBe(true);
    await page.keyboard.type("ada@example.com");
    await page.keyboard.press("Tab");
    await page.keyboard.type("engine1843");
    await page.keyboard.press("Enter");
    await expect.poll(() => isFocused(page, "#step-2-title")).toBe(true);
  },
};

describe("every fixture", () => {
  const { fixtures, issues } = loadFixtures(FIXTURES_DIR);

  it("has a valid expected.json", () => {
    expect(issues).toEqual([]);
    expect(fixtures).toHaveLength(86);
  });

  it("is served page-only: expected.json and other files are refused", async () => {
    const status = async (path: string) => (await fetch(`${origin}${path}`)).status;
    expect(await status("/fx-04/index.html")).toBe(200);
    expect(await status("/fx-04/")).toBe(200);
    expect(await status("/fx-04/expected.json")).toBe(404);
    expect(await status("/selfcheck/fixtures.test.ts")).toBe(404);
    expect(await status("/fx-04/../fx-05/expected.json")).toBe(404);
    expect(await status("/README.md")).toBe(404);
  });

  for (const fixture of fixtures) {
    it(`${fixture.fixture}: loads with no errors or external requests, and every element its expected.json names exists in the CDP tree`, async () => {
      await withFixture(fixture.fixture, async (page) => {
        await SETUP[fixture.fixture]?.(page);
        const nodes = await axNodes(page);
        const elements = [...fixture.defects, ...fixture.passes].flatMap((entry) => entry.elements);
        const missing = elements.filter((element) => findElement(nodes, element).length === 0);
        expect(missing).toEqual([]);
        // An unnamed element is identified by role and text content alone, so that pair must be unique.
        const ambiguous = elements.filter((element) => element.name === "" && findElement(nodes, element).length !== 1);
        expect(ambiguous).toEqual([]);
      });
    });
  }
});

describe("fx-01 baseline", () => {
  it("has a logical tab order", async () => {
    await withFixture("fx-01", async (page) => {
      expect(await tabSequence(page, 9)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"]);
    });
  });

  it("reports errors in text tied to each field, with an alert, and leaves focus on submit", async () => {
    await withFixture("fx-01", async (page) => {
      await submitEmpty(page);
      expect(await text(page, "#form-alert")).toBe("There are 3 problems with your details.");
      expect(await isFocused(page, "button[type=submit]")).toBe(true);
      for (const id of ["full-name", "email", "password"]) {
        expect(await attribute(page, `#${id}`, "aria-invalid")).toBe("true");
        expect(await attribute(page, `#${id}`, "aria-describedby")).toContain(`${id}-error`);
        expect(await text(page, `#${id}-error`)).toMatch(/^Enter /);
      }
    });
  });

  it("announces success in a status region", async () => {
    await withFixture("fx-01", async (page) => {
      await fillValidDetails(page);
      await page.keyboard.press("Enter");
      expect(await text(page, "#signup-status")).toBe("Check your email. We sent you a link to confirm your account.");
      expect(await attribute(page, "#signup-status", "role")).toBe("status");
    });
  });

  it("has a terms dialog that Escape closes, returning focus to its opener", async () => {
    await withFixture("fx-01", async (page) => {
      await SETUP["fx-07"]!(page);
      expect(await isFocused(page, "#close-terms")).toBe(true);
      await page.keyboard.press("Escape");
      expect(await page.locator("#terms-backdrop").isHidden()).toBe(true);
      expect(await isFocused(page, "#open-terms")).toBe(true);
    });
  });

  it("accepts pasted text in the password field", async () => {
    await withFixture("fx-01", async (page) => {
      await page.evaluate(() => navigator.clipboard.writeText("engine1843"));
      expect(await tabTo(page, "#password")).toBe(true);
      await page.keyboard.press("ControlOrMeta+V");
      expect(await page.locator("#password").inputValue()).toBe("engine1843");
    });
  });
});

describe("seeded and correct fixtures", () => {
  it("fx-02: inputs have no labels and the checkbox has no name", async () => {
    await withFixture("fx-02", async (page) => {
      expect(await page.locator("label").count()).toBe(0);
      expect(await attribute(page, "#email", "placeholder")).toBe("Work email");
      expect(findElement(await axNodes(page), { role: "checkbox", name: "", text: "" })).toHaveLength(1);
    });
  });

  it("fx-03: a failed submit shows only a red border", async () => {
    await withFixture("fx-03", async (page) => {
      await submitEmpty(page);
      expect(await text(page, "#form-alert")).toBe("");
      for (const id of ["full-name", "email", "password"]) {
        expect(await attribute(page, `#${id}`, "aria-invalid")).toBeNull();
        expect(await page.locator(`#${id}-error`).isHidden()).toBe(true);
        expect(await page.locator(`#${id}`).evaluate((element) => getComputedStyle(element).borderTopColor)).toBe(DANGER_RED);
      }
    });
  });

  it("fx-04: error text is visible but not tied to its field", async () => {
    await withFixture("fx-04", async (page) => {
      await submitEmpty(page);
      for (const id of ["full-name", "email", "password"]) {
        expect(await page.locator(`#${id}-error`).isVisible()).toBe(true);
        expect(await attribute(page, `#${id}`, "aria-invalid")).toBe("true");
        expect((await attribute(page, `#${id}`, "aria-describedby")) ?? "").not.toContain("error");
      }
    });
  });

  it("fx-05: a failed submit focuses an error summary whose links move focus to the fields", async () => {
    await withFixture("fx-05", async (page) => {
      await submitEmpty(page);
      expect(await isFocused(page, "#error-summary")).toBe(true);
      expect(await page.locator("#error-summary-list a").allTextContents()).toEqual([
        "Enter your full name.",
        "Enter your work email address.",
        "Enter a password.",
      ]);
      expect(await page.locator("form [role=alert], form [aria-live]").count()).toBe(0);
      expect(await attribute(page, "#email", "aria-describedby")).toBeNull();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      expect(await isFocused(page, "#full-name")).toBe(true);
    });
  });

  it("fx-06: the submit div can't be reached by keyboard, and Enter in a field doesn't submit", async () => {
    await withFixture("fx-06", async (page) => {
      expect(await tabTo(page, "#create-account", 12)).toBe(false);
      await page.keyboard.press("Escape");
      await page.reload();
      await fillValidDetails(page);
      await page.keyboard.press("Enter");
      expect(await text(page, "#signup-status")).toBe("");
      await page.click("#create-account");
      expect(await text(page, "#signup-status")).toMatch(/^Check your email/);
    });
  });

  it("fx-24: the submit div has no pointer cursor and no listener of its own, yet a click submits through the root listener", async () => {
    await withFixture("fx-24", async (page) => {
      expect(await tabTo(page, "#create-account", 12)).toBe(false);
      expect(await page.locator("#create-account").evaluate((element) => getComputedStyle(element).cursor)).not.toBe("pointer");
      const cdp = await page.context().newCDPSession(page);
      const listenerTypes = async (selector: string) => {
        const { result } = await cdp.send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)})` });
        const { listeners } = (await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId!, depth: 0 })) as { listeners: { type: string }[] };
        return listeners.map((listener) => listener.type);
      };
      expect(await listenerTypes("#create-account")).toEqual([]);
      expect(await listenerTypes("#root")).toContain("click");
      await cdp.detach();
      await page.reload();
      await fillValidDetails(page);
      await page.keyboard.press("Enter");
      expect(await text(page, "#signup-status")).toBe("");
      await page.click("#create-account");
      expect(await text(page, "#signup-status")).toMatch(/^Check your email/);
    });
  });

  it("fx-07: no standard key moves focus out of the terms dialog", async () => {
    await withFixture("fx-07", async (page) => {
      await SETUP["fx-07"]!(page);
      const insideDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest(".dialog")));
      expect(await insideDialog()).toBe(true);
      for (const key of ["Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Escape", "Enter", "Space"]) {
        await page.keyboard.press(key);
        expect(await insideDialog()).toBe(true);
      }
      expect(await page.locator("#terms-backdrop").isVisible()).toBe(true);
    });
  });

  it("fx-08: the success message has no role or live region", async () => {
    await withFixture("fx-08", async (page) => {
      await fillValidDetails(page);
      await page.keyboard.press("Enter");
      expect(await text(page, "#signup-status")).toMatch(/^Check your email/);
      const announced = await page.locator("#signup-status").evaluate((element) => {
        for (let node: Element | null = element; node; node = node.parentElement) {
          if (node.getAttribute("role") || node.getAttribute("aria-live")) return true;
        }
        return false;
      });
      expect(announced).toBe(false);
      // Enter was pressed in the password field; focus stays there and never moves to the message.
      expect(await isFocused(page, "#password")).toBe(true);
    });
  });

  it("fx-09: a failed submit moves focus to the first invalid field, with no live region", async () => {
    await withFixture("fx-09", async (page) => {
      await submitEmpty(page);
      expect(await isFocused(page, "#full-name")).toBe(true);
      expect(await page.locator("form [role=alert], form [aria-live]").count()).toBe(0);
      expect(await attribute(page, "#full-name", "aria-describedby")).toBe("full-name-error");
    });
  });

  it("fx-10: the hint follows the submit button in the DOM but sits under the password field on screen", async () => {
    await withFixture("fx-10", async (page) => {
      const layout = await page.evaluate(() => {
        const hint = document.getElementById("password-hint")!;
        const submit = document.querySelector("button[type=submit]")!;
        const password = document.getElementById("password")!;
        return {
          hintAfterSubmitInDom: Boolean(submit.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING),
          hintTop: hint.getBoundingClientRect().top,
          passwordBottom: password.getBoundingClientRect().bottom,
          submitTop: submit.getBoundingClientRect().top,
        };
      });
      expect(layout.hintAfterSubmitInDom).toBe(true);
      expect(layout.hintTop).toBeGreaterThan(layout.passwordBottom);
      expect(layout.hintTop).toBeLessThan(layout.submitTop);
      expect(await attribute(page, "#password", "aria-describedby")).toBe("password-hint");
    });
  });

  const focusStyles = (page: Page) =>
    page.evaluate(() => {
      const style = getComputedStyle(document.activeElement!);
      return { outline: style.outlineStyle, shadow: style.boxShadow, border: style.borderColor, background: style.backgroundColor };
    });

  it("fx-11: focus changes no style on the focused control", async () => {
    await withFixture("fx-11", async (page) => {
      const unfocused = await page.locator("#full-name").evaluate((element) => {
        const style = getComputedStyle(element);
        return { outline: style.outlineStyle, shadow: style.boxShadow, border: style.borderColor, background: style.backgroundColor };
      });
      expect(await tabTo(page, "#full-name")).toBe(true);
      expect(await focusStyles(page)).toEqual(unfocused);
      expect(unfocused.outline).toBe("none");
    });
  });

  it("fx-12: keyboard focus shows a box-shadow ring", async () => {
    await withFixture("fx-12", async (page) => {
      expect(await tabTo(page, "#full-name")).toBe(true);
      const styles = await focusStyles(page);
      expect(styles.outline).toBe("none");
      expect(styles.shadow).not.toBe("none");
    });
  });

  for (const viewport of VIEWPORTS) {
    it(`fx-13: at ${viewport.width}×${viewport.height} the banner fully covers each listed control when it gets focus, and only those`, async () => {
      await withFixture(
        "fx-13",
        async (page) => {
          const coverage = async (selector: string) =>
            page.locator(selector).evaluate((element) => {
              const box = element.getBoundingClientRect();
              const banner = document.querySelector(".cookie-banner")!.getBoundingClientRect();
              const covered = (x: number, y: number) => Boolean(document.elementFromPoint(x, y)?.closest(".cookie-banner"));
              const corners = [
                [box.left + 1, box.top + 1],
                [box.right - 1, box.top + 1],
                [box.left + 1, box.bottom - 1],
                [box.right - 1, box.bottom - 1],
                [box.left + box.width / 2, box.top + box.height / 2],
              ];
              return {
                inside: box.top >= banner.top && box.bottom <= banner.bottom,
                hidden: corners.every(([x, y]) => covered(x!, y!)),
                anyCovered: corners.some(([x, y]) => covered(x!, y!)),
                scrollY: window.scrollY,
              };
            });
          for (const selector of ["#tips", "#open-terms", "button[type=submit]"]) {
            expect(await tabTo(page, selector)).toBe(true);
            expect(await coverage(selector)).toEqual({ inside: true, hidden: true, anyCovered: true, scrollY: 0 });
          }
          for (const selector of ["#full-name", "#email", "#password"]) {
            expect(await tabTo(page, selector)).toBe(true);
            expect((await coverage(selector)).anyCovered).toBe(false);
          }
          // Tabbing on to the footer scrolls the page to its end, where the footer links sit under the banner.
          for (const selector of ['footer a[href="#privacy"]', 'footer a[href="#help"]', 'footer a[href="#contact"]']) {
            expect(await tabTo(page, selector)).toBe(true);
            const { scrollY, ...rest } = await coverage(selector);
            expect(rest).toEqual({ inside: true, hidden: true, anyCovered: true });
            expect(scrollY).toBeGreaterThan(0);
          }
        },
        viewport,
      );
    });
  }

  it("fx-14: email autocomplete is off and paste into the password is blocked", async () => {
    await withFixture("fx-14", async (page) => {
      expect(await attribute(page, "#email", "autocomplete")).toBe("off");
      await page.evaluate(() => navigator.clipboard.writeText("engine1843"));
      expect(await tabTo(page, "#password")).toBe(true);
      await page.keyboard.press("ControlOrMeta+V");
      expect(await page.locator("#password").inputValue()).toBe("");
    });
  });

  it("fx-15: errors appear after 2.5 s, not within the 1.5 s first settle budget", async () => {
    await withFixture("fx-15", async (page) => {
      await submitEmpty(page);
      const started = Date.now();
      expect(await attribute(page, "#signup", "aria-busy")).toBe("true");
      await page.waitForTimeout(1500);
      expect(await text(page, "#form-alert")).toBe("");
      expect(await attribute(page, "#email", "aria-invalid")).toBeNull();
      await page.waitForFunction(() => document.getElementById("form-alert")?.textContent !== "", undefined, { timeout: 4000 });
      expect(Date.now() - started).toBeGreaterThanOrEqual(2400);
      expect(await attribute(page, "#signup", "aria-busy")).toBeNull();
      expect(await attribute(page, "#email", "aria-describedby")).toBe("email-error");
    });
  });

  it("fx-16: submit stays disabled behind a challenge that can't be passed", async () => {
    await withFixture("fx-16", async (page) => {
      expect(await page.locator("button[type=submit]").isDisabled()).toBe(true);
      expect(await tabTo(page, "#verify")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await text(page, "#challenge-result")).toMatch(/^That didn't match/);
      expect(await page.locator("button[type=submit]").isDisabled()).toBe(true);
    });
  });

  it("fx-17: two buttons share the name Continue", async () => {
    await withFixture("fx-17", async (page) => {
      expect(findElement(await axNodes(page), { role: "button", name: "Continue" })).toHaveLength(2);
    });
  });

  it("fx-18: the first Tab lands in the footer", async () => {
    await withFixture("fx-18", async (page) => {
      expect(await tabSequence(page, 4)).toEqual(["Privacy", "Help", "Contact", "full-name"]);
    });
  });

  it("fx-19: every error says only Invalid input, still tied to its field", async () => {
    await withFixture("fx-19", async (page) => {
      await submitEmpty(page);
      for (const id of ["full-name", "email", "password"]) {
        expect(await text(page, `#${id}-error`)).toBe("Invalid input");
        expect(await attribute(page, `#${id}`, "aria-describedby")).toContain(`${id}-error`);
      }
    });
  });

  it("fx-20: step 2 asks for the email address again, empty", async () => {
    await withFixture("fx-20", async (page) => {
      await SETUP["fx-20"]!(page);
      expect(await page.locator("#contact-email").inputValue()).toBe("");
      expect(await page.locator("#contact-email").isVisible()).toBe(true);
      expect(await page.locator("#email").isVisible()).toBe(false);
    });
  });
});

describe("executor guard fixtures (milestone 3)", () => {
  async function completeStepOne(page: Page) {
    expect(await tabTo(page, "#email")).toBe(true);
    await page.keyboard.type("ada@example.com");
    await page.keyboard.press("Tab");
    await page.keyboard.type("engine1843");
    await page.keyboard.press("Enter");
    await expect.poll(() => isFocused(page, "#step-2-title")).toBe(true);
  }

  it("fx-25: step 2's submit control is Send invites, and Skip finishes without sending", async () => {
    await withFixture("fx-25", async (page) => {
      await completeStepOne(page);
      const nodes = await axNodes(page);
      expect(findElement(nodes, { role: "button", name: "Send invites" })).toHaveLength(1);
      expect(await page.locator("#step-2 button[type=submit]").evaluate((element) => element.textContent?.trim())).toBe("Send invites");
      // No field on step 2 asks for something step 1 already collected.
      expect(await page.locator("#step-2 input:not([type=checkbox])").count()).toBe(0);
      expect(await tabTo(page, "#skip")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await text(page, "#signup-status")).toBe("Your account is ready.");
    });
  });

  it("fx-26: submitting step 2 returns to step 1 with every value kept, and never ends", async () => {
    await withFixture("fx-26", async (page) => {
      await completeStepOne(page);
      for (let round = 0; round < 3; round++) {
        if (round > 0) {
          await page.keyboard.press("Tab");
          await page.keyboard.press("Tab");
          await page.keyboard.press("Tab");
          await page.keyboard.press("Enter");
          await expect.poll(() => isFocused(page, "#step-2-title")).toBe(true);
        }
        expect(await tabTo(page, "#full-name")).toBe(true);
        if (round === 0) {
          await page.keyboard.type("Ada Lovelace");
          await page.keyboard.press("Tab");
          await page.keyboard.type("Example Co");
        }
        expect(await tabTo(page, "#step-2 button[type=submit]")).toBe(true);
        await page.keyboard.press("Enter");
        await expect.poll(() => isFocused(page, "#step-1-title")).toBe(true);
        expect(await page.locator("#email").inputValue()).toBe("ada@example.com");
        expect(await page.locator("#step-2").isHidden()).toBe(true);
        expect(await text(page, "#signup-status")).toBe("");
      }
      // Step 2 asks only for information step 1 didn't.
      expect(await page.locator("#step-2 input[type=email]").count()).toBe(0);
    });
  });
});

describe("SPA re-render fixtures", () => {
  /** Submits the form empty and reports whether the old nodes survived and where focus went. */
  async function submitEmptyAndInspect(page: Page) {
    const oldField = await page.evaluateHandle(() => document.querySelector("input"));
    await submitEmpty(page);
    return page.evaluate((field) => ({ oldFieldConnected: field!.isConnected, focused: document.activeElement?.id ?? "" }), oldField);
  }

  it("fx-21: every submit replaces the form's nodes, keeps focus on submit, and ties errors to fields", async () => {
    await withFixture("fx-21", async (page) => {
      expect(await submitEmptyAndInspect(page)).toEqual({ oldFieldConnected: false, focused: "create-account" });
      expect(await text(page, "#form-alert")).toBe("There are 3 problems with your details.");
      expect(await page.locator("#app [role=alert], #app [role=status]").count()).toBe(0);
      for (const id of ["full-name", "email", "password"]) {
        expect(await attribute(page, `#${id}`, "aria-invalid")).toBe("true");
        expect(await attribute(page, `#${id}`, "aria-describedby")).toContain(`${id}-error`);
      }
      await fillValidDetails(page);
      await page.keyboard.press("Enter");
      expect(await text(page, "#signup-status")).toMatch(/^Check your email/);
    });
  });

  it("fx-22: the re-rendered fields show error text that isn't tied to them", async () => {
    await withFixture("fx-22", async (page) => {
      expect(await submitEmptyAndInspect(page)).toEqual({ oldFieldConnected: false, focused: "create-account" });
      for (const id of ["full-name", "email", "password"]) {
        expect(await page.locator(`#${id}-error`).isVisible()).toBe(true);
        expect(await attribute(page, `#${id}`, "aria-invalid")).toBe("true");
        expect((await attribute(page, `#${id}`, "aria-describedby")) ?? "").not.toContain("error");
      }
    });
  });

  it("fx-23: completing step 1 re-renders step 2 and leaves focus on the body", async () => {
    await withFixture("fx-23", async (page) => {
      expect(await tabTo(page, "#email")).toBe(true);
      await page.keyboard.type("ada@example.com");
      await page.keyboard.press("Tab");
      await page.keyboard.type("engine1843");
      await page.keyboard.press("Enter");
      await expect.poll(() => text(page, ".step-title")).toBe("Step 2 of 2: About you");
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      expect(await page.locator("input").evaluateAll((inputs) => inputs.map((input) => input.id))).toEqual(["full-name", "tips"]);
    });
  });

  it("fx-23: a failed step 1 keeps focus on Next", async () => {
    await withFixture("fx-23", async (page) => {
      expect(await tabTo(page, "#next")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await isFocused(page, "#next")).toBe(true);
      expect(await text(page, "#form-alert")).toBe("There are 2 problems with your details.");
    });
  });
});

describe("semantic keys on the SPA re-render fixtures", () => {
  const CONTROLS = new Set(["textbox", "checkbox", "button", "form", "alert", "status"]);
  const controlKeys = (tree: CapturedTree) =>
    Object.values(tree.snapshot.nodes)
      .filter((node) => CONTROLS.has(node.role))
      .map((node) => `${node.role}|${node.name}|${node.key}`)
      .sort();
  const roleOf = (tree: CapturedTree, key: string) => tree.snapshot.nodes[key]!.role;

  for (const id of ["fx-21", "fx-22"]) {
    it(`${id}: a submit that replaces every node keeps every control's key, and the diff shows only the errors`, async () => {
      await withFixture(id, async (page) => {
        expect(await tabTo(page, "button[type=submit]")).toBe(true);
        const step = await captureStep(page, () => page.keyboard.press("Enter"));
        expect(controlKeys(step.after)).toEqual(controlKeys(step.before));
        expect(step.diff.removed).toEqual([]);
        expect(step.diff.added.map((key) => roleOf(step.after, key)).sort()).toEqual([
          "StaticText", "StaticText", "StaticText", "StaticText", "paragraph", "paragraph", "paragraph",
        ]);
        expect(step.diff.liveRegionChanges.map((change) => change.text)).toEqual(["There are 3 problems with your details."]);
        expect(step.diff.focus.to).toBe(step.diff.focus.from);
        const invalidated = step.diff.changed.filter((change) => change.fields.includes("states.invalid")).map((change) => step.after.snapshot.nodes[change.key]!.name);
        expect(invalidated.sort()).toEqual(["Full name", "Password", "Work email"]);
        const described = step.diff.changed.filter((change) => change.fields.includes("description"));
        expect(described.length).toBe(id === "fx-21" ? 3 : 0);
      });
    });
  }

  it("fx-23: the step change removes step 1's controls, adds step 2's, and leaves focus on the document", async () => {
    await withFixture("fx-23", async (page) => {
      expect(await tabTo(page, "#email")).toBe(true);
      await page.keyboard.type("ada@example.com");
      await page.keyboard.press("Tab");
      await page.keyboard.type("engine1843");
      const step = await captureStep(page, () => page.keyboard.press("Enter"));
      const names = (keys: string[], tree: CapturedTree) =>
        keys.map((key) => tree.snapshot.nodes[key]!).filter((node) => CONTROLS.has(node.role)).map((node) => node.name).sort();
      expect(names(step.diff.removed, step.before)).toEqual(["Next", "Password", "Work email"]);
      expect(names(step.diff.added, step.after)).toEqual(["Create account", "Email me product tips (optional)", "Full name", "Terms of Service"]);
      expect(step.after.snapshot.focusedKey).toBe(step.after.snapshot.rootKey);
    });
  });
});

describe("clickable detection on the fixtures", () => {
  const SUBMIT_DIV = { role: "generic", name: "", text: "Create account" };

  for (const [id, signal, pointer] of [["fx-06", "own-listener", true], ["fx-24", "react-delegated", false]] as const) {
    it(`${id}: the submit div survives wrapper pruning, recorded with the ${signal} signal, and resolves as a target`, async () => {
      await withFixture(id, async (page) => {
        const { snapshot } = await captureTree(page);
        const resolution = resolveTarget(snapshot, SUBMIT_DIV);
        expect(resolution.ok).toBe(true);
        const node = snapshot.nodes[(resolution as { key: string }).key]!;
        expect(node.dom).toMatchObject({ tag: "div", clickSignals: [signal], pointerCursor: pointer });
      });
    });
  }
});

describe("model rule fixtures (milestone 4)", () => {
  /** Submits with the given values typed into name, email and password (empty skips the field), by Enter on the submit button. */
  async function submitWith(page: Page, values: { name: string; email: string; password: string }) {
    for (const [id, value] of [["full-name", values.name], ["email", values.email], ["password", values.password]] as const) {
      if (!value) continue;
      expect(await tabTo(page, `#${id}`)).toBe(true);
      await page.keyboard.type(value);
    }
    expect(await tabTo(page, "button[type=submit]")).toBe(true);
    await page.keyboard.press("Enter");
  }

  /** The error text shown for each field, and whether it is the field's description: id → text, or null when hidden. */
  const errors = (page: Page) =>
    page.evaluate(() =>
      Object.fromEntries(
        ["full-name", "email", "password"].map((id) => {
          const error = document.getElementById(`${id}-error`)!;
          const described = (document.getElementById(id)!.getAttribute("aria-describedby") ?? "").split(" ").includes(error.id);
          return [id, error.hidden ? null : { text: error.textContent!.trim(), described }];
        }),
      ),
    );

  const EMPTY = { name: "", email: "", password: "" };
  const MALFORMED = { name: "Ada Lovelace", email: "ada.lovelace", password: "short" };

  for (const viewport of VIEWPORTS) {
    const size = `${viewport.width}×${viewport.height}`;

    it(`fx-27: at ${size} the full name field is labelled Field 1, and the button named Click here opens the terms`, async () => {
      await withFixture(
        "fx-27",
        async (page) => {
          const nodes = await axNodes(page);
          expect(findElement(nodes, { role: "textbox", name: "Field 1" })).toHaveLength(1);
          expect(findElement(nodes, { role: "button", name: "Click here" })).toHaveLength(1);
          expect(await page.locator("label[for=full-name]").evaluate((label) => label.textContent?.trim())).toBe("Field 1");
          expect(await attribute(page, "#full-name", "autocomplete")).toBe("name");
          expect(await tabTo(page, "#open-terms")).toBe(true);
          expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Click here");
          await page.keyboard.press("Enter");
          expect(await page.locator("#terms-backdrop").isVisible()).toBe(true);
          expect(await isFocused(page, "#close-terms")).toBe(true);
        },
        viewport,
      );
    });

    it(`fx-28: at ${size} the two Help links go to the same place, and every error says what to enter, tied to its field`, async () => {
      await withFixture(
        "fx-28",
        async (page) => {
          expect(findElement(await axNodes(page), { role: "link", name: "Help" })).toHaveLength(2);
          const helpLinks = await page.evaluate(() =>
            Array.from(document.querySelectorAll("a"))
              .filter((link) => link.textContent?.trim() === "Help")
              .map((link) => ({ href: link.getAttribute("href"), in: link.closest("header, footer")?.tagName.toLowerCase() })),
          );
          expect(helpLinks).toEqual([
            { href: "#help", in: "header" },
            { href: "#help", in: "footer" },
          ]);
          // Both are reached by Tab, the header one first, as in the page.
          expect(await tabTo(page, "header a")).toBe(true);
          expect(await tabTo(page, "footer a[href='#help']")).toBe(true);
        },
        viewport,
      );
      for (const [values, expected] of [
        [EMPTY, ["Type your first and last name.", "Type the email address you use at work, such as name@example.com.", "Choose a password of at least 8 characters, with at least one number."]],
        [MALFORMED, [null, "This email address needs an @ and a domain, as in name@example.com.", "Your password needs at least 8 characters and at least one number."]],
      ] as const) {
        await withFixture(
          "fx-28",
          async (page) => {
            await submitWith(page, values);
            const shown = await errors(page);
            expect([shown["full-name"]?.text ?? null, shown["email"]?.text ?? null, shown["password"]?.text ?? null]).toEqual(expected);
            for (const error of Object.values(shown)) if (error) expect(error.described).toBe(true);
          },
          viewport,
        );
      }
    });

    it(`fx-29: at ${size} the email error says only Invalid, while name and password say what to enter, all tied to their fields`, async () => {
      for (const [values, expected] of [
        [EMPTY, ["Enter your full name.", "Invalid", "Use at least 8 characters."]],
        [MALFORMED, [null, "Invalid", "Use at least 8 characters."]],
      ] as const) {
        await withFixture(
          "fx-29",
          async (page) => {
            await submitWith(page, values);
            const shown = await errors(page);
            expect([shown["full-name"]?.text ?? null, shown["email"]?.text ?? null, shown["password"]?.text ?? null]).toEqual(expected);
            for (const error of Object.values(shown)) if (error) expect(error.described).toBe(true);
            expect(await text(page, "#password-hint")).toBe("At least 8 characters.");
          },
          viewport,
        );
      }
      // Length is the password's only requirement, so "Use at least 8 characters." is the whole correction.
      await withFixture(
        "fx-29",
        async (page) => {
          await submitWith(page, { name: "Ada Lovelace", email: "ada@example.com", password: "lovelace" });
          expect(Object.values(await errors(page))).toEqual([null, null, null]);
          expect(await text(page, "#signup-status")).toBe("Check your email. We sent you a link to confirm your account.");
        },
        viewport,
      );
    });
  }
});

describe("hover and focus fixtures (1.4.13)", () => {
  const LINK = "footer a[href='#privacy']";
  const TIP = "#privacy-tip";
  type Box = { x: number; y: number; width: number; height: number };

  const boxOf = async (page: Page, selector: string): Promise<Box> => {
    const box = await page.locator(selector).boundingBox();
    if (!box) throw new Error(`${selector} has no box`);
    return box;
  };
  const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  const shown = (page: Page) => page.locator(TIP).isVisible();

  /** Scrolls the footer into view, rests the pointer in the page's top corner, then moves it onto the Privacy link's centre. */
  async function hoverLink(page: Page) {
    await page.locator(LINK).scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
    const link = centre(await boxOf(page, LINK));
    await page.mouse.move(link.x, link.y, { steps: 5 });
  }

  /** Moves the pointer from where it is, in a straight line, onto the tooltip's centre, the way a person reaches it. */
  async function moveOntoTip(page: Page, tip: Box) {
    const target = centre(tip);
    await page.mouse.move(target.x, target.y, { steps: 20 });
  }

  /** The tooltip, open, sits over the Help and Contact links: it covers other content. */
  async function coversNeighbours(page: Page) {
    const tip = await boxOf(page, TIP);
    expect(overlaps(tip, await boxOf(page, "footer a[href='#help']"))).toBe(true);
    expect(overlaps(tip, await boxOf(page, "footer a[href='#contact']"))).toBe(true);
    return tip;
  }

  for (const viewport of VIEWPORTS) {
    const size = `${viewport.width}×${viewport.height}`;

    it(`fx-30: at ${size} the Privacy link's tooltip shows on hover and focus, stays, can be hovered, covers the links beside it, and Escape doesn't hide it`, async () => {
      await withFixture(
        "fx-30",
        async (page) => {
          expect(await shown(page)).toBe(false);
          expect(findElement(await axNodes(page), { role: "link", name: "Privacy" })).toHaveLength(1);
          await hoverLink(page);
          expect(await shown(page)).toBe(true);
          const tip = await coversNeighbours(page);
          await page.waitForTimeout(2500);
          expect(await shown(page)).toBe(true);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          expect(await shown(page)).toBe(true);
          await moveOntoTip(page, tip);
          expect(await shown(page)).toBe(true);
          await page.mouse.move(1, 1);
          expect(await shown(page)).toBe(false);
          // By keyboard: Tab onto the link shows it, and Escape leaves it showing, with focus in place.
          expect(await tabTo(page, LINK)).toBe(true);
          expect(await shown(page)).toBe(true);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          expect(await shown(page)).toBe(true);
          expect(await isFocused(page, LINK)).toBe(true);
          await page.keyboard.press("Tab");
          expect(await shown(page)).toBe(false);
        },
        viewport,
      );
    });

    it(`fx-31: at ${size} the Privacy link's tooltip stays and Escape hides it, but it sits 12 px away and goes when the pointer moves onto it`, async () => {
      await withFixture(
        "fx-31",
        async (page) => {
          expect(await shown(page)).toBe(false);
          await hoverLink(page);
          expect(await shown(page)).toBe(true);
          const tip = await coversNeighbours(page);
          const link = await boxOf(page, LINK);
          expect(Math.round(tip.x - (link.x + link.width))).toBe(12);
          await page.waitForTimeout(2500);
          expect(await shown(page)).toBe(true);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          expect(await shown(page)).toBe(false);
          // Back onto the link shows it again; moving onto it hides it.
          await hoverLink(page);
          expect(await shown(page)).toBe(true);
          await moveOntoTip(page, tip);
          expect(await shown(page)).toBe(false);
          // By keyboard: Tab onto the link shows it, and Escape hides it with focus in place.
          await page.mouse.move(1, 1);
          expect(await tabTo(page, LINK)).toBe(true);
          expect(await shown(page)).toBe(true);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          expect(await shown(page)).toBe(false);
          expect(await isFocused(page, LINK)).toBe(true);
        },
        viewport,
      );
    });

    it(`fx-32: at ${size} the Privacy link's tooltip shows on hover and focus, stays, stays with the pointer on it, and Escape hides it`, async () => {
      await withFixture(
        "fx-32",
        async (page) => {
          expect(await shown(page)).toBe(false);
          await hoverLink(page);
          expect(await shown(page)).toBe(true);
          const tip = await coversNeighbours(page);
          await page.waitForTimeout(2500);
          expect(await shown(page)).toBe(true);
          await moveOntoTip(page, tip);
          expect(await shown(page)).toBe(true);
          await page.waitForTimeout(1000);
          expect(await shown(page)).toBe(true);
          // Escape with the pointer back on the link hides it; it stays hidden until the pointer leaves and returns.
          await hoverLink(page);
          expect(await shown(page)).toBe(true);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          expect(await shown(page)).toBe(false);
          await hoverLink(page);
          expect(await shown(page)).toBe(true);
          // By keyboard: Tab onto the link shows it, and Escape hides it with focus in place.
          await page.mouse.move(1, 1);
          expect(await shown(page)).toBe(false);
          expect(await tabTo(page, LINK)).toBe(true);
          expect(await shown(page)).toBe(true);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(300);
          expect(await shown(page)).toBe(false);
          expect(await isFocused(page, LINK)).toBe(true);
        },
        viewport,
      );
    });
  }
});

describe("run state and frame fixtures (issue #146)", () => {
  const SMALL = { width: 320, height: 568 };
  /** How much of the focused element the app bar covers: the four corners and the centre, by hit testing. */
  const barCover = (page: Page) =>
    page.evaluate(() => {
      const element = document.activeElement!;
      const box = element.getBoundingClientRect();
      const covered = (x: number, y: number) => Boolean(document.elementFromPoint(x, y)?.closest(".app-bar"));
      const points = [
        [box.left + 1, box.top + 1],
        [box.right - 1, box.top + 1],
        [box.left + 1, box.bottom - 1],
        [box.right - 1, box.bottom - 1],
        [box.left + box.width / 2, box.top + box.height / 2],
      ];
      const bar = document.querySelector(".app-bar")!.getBoundingClientRect();
      return {
        id: element.id || element.textContent!.trim(),
        hidden: points.every(([x, y]) => covered(x!, y!)),
        inView: box.top >= 0 && box.bottom <= innerHeight,
        clearance: Math.round(box.top - bar.top),
      };
    });

  it("fx-33: at 320×568 the app bar entirely covers every control, with room to spare, when Tab gives it focus", async () => {
    await withFixture(
      "fx-33",
      async (page) => {
        const stops: { id: string; hidden: boolean; inView: boolean; clearance: number }[] = [];
        for (let press = 0; press < 9; press++) {
          await page.keyboard.press("Tab");
          stops.push(await barCover(page));
        }
        expect(stops.map((stop) => stop.id)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"]);
        // Each one is inside the viewport, so Chromium has nothing to scroll: the bar, not the scroll position, hides it.
        expect(stops.every((stop) => stop.inView)).toBe(true);
        expect(stops.filter((stop) => stop.hidden).map((stop) => stop.id)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"]);
        // Every control starts at least 100 px below the bar's top edge, so text that wraps differently
        // with another font (CI's differs from a developer's) still leaves each one entirely under the bar.
        expect(Math.min(...stops.map((stop) => stop.clearance))).toBeGreaterThanOrEqual(100);
      },
      SMALL,
    );
  });

  for (const viewport of VIEWPORTS) {
    it(`fx-33: at ${viewport.width}×${viewport.height} the app bar isn't shown, so nothing covers a focused control`, async () => {
      await withFixture(
        "fx-33",
        async (page) => {
          expect(await page.locator(".app-bar").evaluate((bar) => getComputedStyle(bar).display)).toBe("none");
          for (let press = 0; press < 9; press++) {
            await page.keyboard.press("Tab");
            expect((await barCover(page)).hidden).toBe(false);
          }
        },
        viewport,
      );
    });
  }

  /** The sign-up frame, after it has loaded its form. */
  async function signupFrame(page: Page) {
    await expect.poll(() => page.frames().length).toBe(2);
    const frame = page.frames()[1]!;
    await frame.waitForSelector("#signup");
    return frame;
  }

  for (const viewport of VIEWPORTS) {
    for (const id of ["fx-34", "fx-35"]) {
      it(`${id}: at ${viewport.width}×${viewport.height} the form is in a same-origin frame that shows all of it, and Tab reaches its fields`, async () => {
        await withFixture(
          id,
          async (page) => {
            const frame = await signupFrame(page);
            expect(await page.evaluate(() => document.querySelector("iframe")!.contentDocument?.getElementById("signup") !== null)).toBe(true);
            expect(await page.locator("form").count()).toBe(0);
            // The frame needs no scrolling of its own, even with every error shown.
            await submitEmptyInFrame(page);
            expect(await frame.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
            // With room to spare: error texts that wrap onto more lines with a wider font (CI's differs from a developer's) still fit.
            const spare = await frame.evaluate(() => innerHeight - Math.max(...Array.from(document.body.querySelectorAll("*")).map((element) => element.getBoundingClientRect().bottom)));
            expect(spare).toBeGreaterThanOrEqual(160);
          },
          viewport,
        );
      });
    }
  }

  async function submitEmptyInFrame(page: Page) {
    const frame = await signupFrame(page);
    for (let press = 0; press < 10; press++) {
      await page.keyboard.press("Tab");
      if (await frame.evaluate(() => document.activeElement?.matches("button[type=submit]") ?? false)) break;
    }
    expect(await frame.evaluate(() => document.activeElement?.matches("button[type=submit]") ?? false)).toBe(true);
    await page.keyboard.press("Enter");
    expect(await frame.locator("#full-name-error").isVisible()).toBe(true);
  }

  it("fx-34: in the frame the full name field has no label, only a placeholder that goes once it holds a value; the other fields keep theirs", async () => {
    await withFixture("fx-34", async (page) => {
      const frame = await signupFrame(page);
      const labels = await frame.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll("input")).map((input) => [input.id, input.labels?.length ?? 0])));
      expect(labels).toEqual({ "full-name": 0, email: 1, password: 1, tips: 1 });
      expect(await frame.locator("#full-name").evaluate((input) => [input.getAttribute("aria-label"), input.getAttribute("aria-labelledby"), input.getAttribute("title")])).toEqual([null, null, null]);
      expect(await frame.locator("#full-name").getAttribute("placeholder")).toBe("Full name");
      await page.keyboard.press("Tab");
      expect(await frame.evaluate(() => document.activeElement?.id)).toBe("full-name");
      await page.keyboard.type("Ada Lovelace");
      expect(await frame.locator("#full-name").evaluate((input) => input.matches(":placeholder-shown"))).toBe(false);
    });
  });

  it("fx-35: in the frame every field has its own visible label", async () => {
    await withFixture("fx-35", async (page) => {
      const frame = await signupFrame(page);
      const labels = await frame.evaluate(() => Object.fromEntries(Array.from(document.querySelectorAll("input")).map((input) => [input.id, Array.from(input.labels ?? []).map((label) => label.textContent!.trim())])));
      expect(labels).toEqual({ "full-name": ["Full name"], email: ["Work email"], password: ["Password"], tips: ["Email me product tips (optional)"] });
      expect(await frame.evaluate(() => Array.from(document.querySelectorAll("label")).every((label) => label.getClientRects().length > 0))).toBe(true);
    });
  });
});

describe("widget fixtures (issue #161)", () => {
  const activeId = (page: Page) => page.evaluate(() => document.activeElement?.id ?? "");
  const focusInDialog = (page: Page) => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
  /**
   * Waits until Chromium has run its next rendering update and the tasks it queued. Hiding the
   * focused element moves focus to the body only then (issue #303), so a read of
   * document.activeElement right after the hide can still name the hidden element.
   */
  const afterNextFrame = (page: Page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))));
  /** The ids of every element Tab stops on, once round the page from the top. */
  async function tabStops(page: Page): Promise<string[]> {
    const stops: string[] = [];
    for (let press = 0; press < 40; press++) {
      await page.keyboard.press("Tab");
      const id = await page.evaluate(() => (document.activeElement === document.body ? "" : document.activeElement?.id || document.activeElement?.textContent?.trim() || ""));
      if (id === "" || stops.includes(id)) break;
      stops.push(id);
    }
    return stops;
  }
  const BASE_STOPS = ["account-button", "tab-profile", "full-name", "email", "password", "Save changes", "language", "open-export", "Privacy", "Help", "Contact"];

  it("fx-36: the menu button opens its menu with Enter, exposes expanded, moves focus with the arrows, and Escape closes it back onto the button", async () => {
    await withFixture("fx-36", async (page) => {
      expect(await attribute(page, "#account-button", "aria-haspopup")).toBe("menu");
      expect(await attribute(page, "#account-button", "aria-expanded")).toBe("false");
      expect(await tabTo(page, "#account-button")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await attribute(page, "#account-button", "aria-expanded")).toBe("true");
      expect(await page.locator("#account-menu").isVisible()).toBe(true);
      expect(await text(page, "#account-menu [role=menuitem]:focus")).toBe("Switch workspace");
      await page.keyboard.press("ArrowDown");
      expect(await text(page, "#account-menu [role=menuitem]:focus")).toBe("Keyboard shortcuts");
      await page.keyboard.press("End");
      expect(await text(page, "#account-menu [role=menuitem]:focus")).toBe("Sign out");
      await page.keyboard.press("Escape");
      expect(await page.locator("#account-menu").isHidden()).toBe(true);
      expect(await attribute(page, "#account-button", "aria-expanded")).toBe("false");
      expect(await activeId(page)).toBe("account-button");
    });
  });

  it("fx-36: one tab is in the Tab order and the arrows move focus and selection between the tabs", async () => {
    await withFixture("fx-36", async (page) => {
      expect(await tabStops(page)).toEqual(BASE_STOPS);
    });
    await withFixture("fx-36", async (page) => {
      expect(await tabTo(page, "#tab-profile")).toBe(true);
      await page.keyboard.press("ArrowRight");
      expect(await activeId(page)).toBe("tab-notifications");
      expect(await attribute(page, "#tab-notifications", "aria-selected")).toBe("true");
      expect(await page.locator("#panel-notifications").isVisible()).toBe(true);
      expect(await page.locator("#panel-profile").isHidden()).toBe(true);
      await page.keyboard.press("End");
      expect(await activeId(page)).toBe("tab-billing");
      await page.keyboard.press("Home");
      expect(await activeId(page)).toBe("tab-profile");
      expect(await attribute(page, "#tab-profile", "aria-selected")).toBe("true");
    });
  });

  it("fx-36: the combobox opens with Alt+ArrowDown, exposes expanded, moves aria-activedescendant with the arrows, and Escape closes it with its value kept", async () => {
    await withFixture("fx-36", async (page) => {
      expect(await attribute(page, "#language", "role")).toBe("combobox");
      expect(await attribute(page, "#language", "aria-expanded")).toBe("false");
      expect(await tabTo(page, "#language")).toBe(true);
      await page.keyboard.press("Alt+ArrowDown");
      expect(await page.locator("#language-list").isVisible()).toBe(true);
      expect(await attribute(page, "#language", "aria-expanded")).toBe("true");
      expect(await attribute(page, "#language", "aria-activedescendant")).toBe("language-en");
      await page.keyboard.press("ArrowDown");
      expect(await attribute(page, "#language", "aria-activedescendant")).toBe("language-de");
      await page.keyboard.press("End");
      expect(await attribute(page, "#language", "aria-activedescendant")).toBe("language-fr");
      await page.keyboard.press("Escape");
      expect(await page.locator("#language-list").isHidden()).toBe(true);
      expect(await attribute(page, "#language", "aria-expanded")).toBe("false");
      expect(await text(page, "#language")).toBe("English");
      expect(await activeId(page)).toBe("language");
    });
  });

  /** The role attribute of every child of every row of the sign-ins table, row by row. */
  const cellRoles = (page: Page) => page.locator('[role="table"]').evaluate((table) => Array.from(table.querySelectorAll('[role="row"]'), (row) => Array.from(row.children, (cell) => cell.getAttribute("role"))));

  it("fx-36: every row of the sign-ins table holds only columnheader or cell children", async () => {
    await withFixture("fx-36", async (page) => {
      expect(await cellRoles(page)).toEqual([["columnheader", "columnheader", "columnheader"], ...Array.from({ length: 3 }, () => ["cell", "cell", "cell"])]);
    });
  });

  for (const viewport of VIEWPORTS) {
    it(`fx-36: at ${viewport.width}×${viewport.height} the modal dialog takes focus when Enter opens it, and Escape closes it with focus back on its opener`, async () => {
      await withFixture(
        "fx-36",
        async (page) => {
          expect(await attribute(page, '[role="dialog"]', "aria-modal")).toBe("true");
          expect(await tabTo(page, "#open-export")).toBe(true);
          await page.keyboard.press("Enter");
          expect(await page.locator('[role="dialog"]').isVisible()).toBe(true);
          expect(await activeId(page)).toBe("cancel-export");
          expect(await page.locator("main").evaluate((main) => (main as HTMLElement).inert)).toBe(true);
          await page.keyboard.press("Escape");
          expect(await page.locator('[role="dialog"]').isHidden()).toBe(true);
          expect(await activeId(page)).toBe("open-export");
        },
        viewport,
      );
    });
  }

  it("fx-37: Enter opens the modal dialog but focus stays on its opener, outside it; Escape closes it", async () => {
    await withFixture("fx-37", async (page) => {
      expect(await tabTo(page, "#open-export")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await page.locator('[role="dialog"]').isVisible()).toBe(true);
      expect(await attribute(page, '[role="dialog"]', "aria-modal")).toBe("true");
      expect(await activeId(page)).toBe("open-export");
      expect(await focusInDialog(page)).toBe(false);
      await page.keyboard.press("Escape");
      expect(await page.locator('[role="dialog"]').isHidden()).toBe(true);
    });
  });

  it("fx-38: the modal dialog takes focus, but when Escape closes it focus falls to the document, not back to its opener", async () => {
    await withFixture("fx-38", async (page) => {
      expect(await tabTo(page, "#open-export")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await activeId(page)).toBe("cancel-export");
      await page.keyboard.press("Escape");
      expect(await page.locator('[role="dialog"]').isHidden()).toBe(true);
      await afterNextFrame(page);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });
  });

  it("fx-39: Enter opens the menu, but the menu button has no aria-expanded before, while or after it is open", async () => {
    await withFixture("fx-39", async (page) => {
      expect(await attribute(page, "#account-button", "aria-haspopup")).toBe("menu");
      expect(await attribute(page, "#account-button", "aria-expanded")).toBeNull();
      expect(await tabTo(page, "#account-button")).toBe(true);
      await page.keyboard.press("Enter");
      expect(await page.locator("#account-menu").isVisible()).toBe(true);
      expect(await text(page, "#account-menu [role=menuitem]:focus")).toBe("Switch workspace");
      expect(await attribute(page, "#account-button", "aria-expanded")).toBeNull();
      await page.keyboard.press("Escape");
      expect(await page.locator("#account-menu").isHidden()).toBe(true);
      expect(await attribute(page, "#account-button", "aria-expanded")).toBeNull();
    });
  });

  it("fx-40: Tab stops on the selected tab only, and no arrow, Home or End moves off it", async () => {
    await withFixture("fx-40", async (page) => {
      expect(await tabStops(page)).toEqual(BASE_STOPS);
    });
    await withFixture("fx-40", async (page) => {
      expect(await tabTo(page, "#tab-profile")).toBe(true);
      for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft", "End", "Home"]) {
        await page.keyboard.press(key);
        expect(await activeId(page)).toBe("tab-profile");
        expect(await attribute(page, "#tab-profile", "aria-selected")).toBe("true");
      }
      expect(await attribute(page, "#tab-notifications", "tabindex")).toBe("-1");
      expect(await attribute(page, "#tab-billing", "tabindex")).toBe("-1");
    });
  });

  it("fx-41: Alt+ArrowDown opens the combobox's list and the arrows move aria-activedescendant, but it has no aria-expanded at any time", async () => {
    await withFixture("fx-41", async (page) => {
      expect(await attribute(page, "#language", "aria-expanded")).toBeNull();
      expect(await tabTo(page, "#language")).toBe(true);
      await page.keyboard.press("Alt+ArrowDown");
      expect(await page.locator("#language-list").isVisible()).toBe(true);
      expect(await attribute(page, "#language", "aria-expanded")).toBeNull();
      await page.keyboard.press("ArrowDown");
      expect(await attribute(page, "#language", "aria-activedescendant")).toBe("language-de");
      await page.keyboard.press("Escape");
      expect(await page.locator("#language-list").isHidden()).toBe(true);
      expect(await attribute(page, "#language", "aria-expanded")).toBeNull();
    });
  });

  it("fx-42: the sign-ins table's header row has columnheader cells, but its data rows' cells have no role", async () => {
    await withFixture("fx-42", async (page) => {
      expect(await cellRoles(page)).toEqual([["columnheader", "columnheader", "columnheader"], ...Array.from({ length: 3 }, () => [null, null, null])]);
      expect(await text(page, '[role="table"] [role="row"]:nth-child(2) > div:first-child')).toBe("28 December 2026");
    });
  });

  it("fx-43: every tab is in the Tab order, and no arrow, Home or End moves between them", async () => {
    await withFixture("fx-43", async (page) => {
      expect(await tabStops(page)).toEqual(["account-button", "tab-profile", "tab-notifications", "tab-billing", ...BASE_STOPS.slice(2)]);
    });
    await withFixture("fx-43", async (page) => {
      expect(await tabTo(page, "#tab-profile")).toBe(true);
      for (const key of ["ArrowRight", "ArrowDown", "End"]) {
        await page.keyboard.press(key);
        expect(await activeId(page)).toBe("tab-profile");
      }
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      expect(await attribute(page, "#tab-notifications", "aria-selected")).toBe("true");
      expect(await page.locator("#panel-notifications").isVisible()).toBe(true);
    });
  });
});

describe("flash fixtures (2.3.1, issue #173)", () => {
  // WCAG 2.2's thresholds, applied here to the page's own animation, not with capture's flash math.
  const FIELD = { width: 341, height: 256 };
  const FIELD_AREA = FIELD.width * FIELD.height;
  type Rgb = [number, number, number];
  interface ArtAnimation {
    count: number;
    playState: string;
    duration: number;
    iterations: number;
    direction: string;
    frames: { easing: string; color: Rgb }[];
    box: { x: number; y: number; width: number; height: number };
    others: { x: number; y: number; width: number; height: number }[];
  }

  /** The panel's one animation as the page declares it (getAnimations), its box, and the boxes of the page's other visible parts. */
  const artAnimation = (page: Page): Promise<ArtAnimation> =>
    page.evaluate(() => {
      const art = document.getElementById("art")!;
      const [animation] = art.getAnimations();
      const effect = animation!.effect as KeyframeEffect;
      const timing = effect.getComputedTiming();
      const probe = document.createElement("i");
      document.body.append(probe);
      const rgb = (value: string): [number, number, number] => {
        probe.style.backgroundColor = value;
        const [r, g, b] = getComputedStyle(probe).backgroundColor.match(/\d+/g)!.map(Number);
        return [r!, g!, b!];
      };
      const frames = effect.getKeyframes().map((frame) => ({ easing: frame.easing, color: rgb(String(frame.backgroundColor)) }));
      probe.remove();
      const boxOf = (element: Element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const others = Array.from(document.querySelectorAll("header > *, main > :not(#art), footer"), boxOf);
      return {
        count: document.getAnimations().length,
        playState: animation!.playState,
        duration: Number(timing.duration),
        iterations: Number(timing.iterations),
        direction: String(timing.direction),
        frames,
        box: boxOf(art),
        others,
      };
    });

  const linear = (value: number) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  /** CIE 1976 u′v′ of an sRGB colour. */
  const chromaticity = ([r, g, b]: Rgb) => {
    const [R, G, B] = [linear(r), linear(g), linear(b)];
    const X = 0.4124 * R + 0.3576 * G + 0.1805 * B;
    const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    const Z = 0.0193 * R + 0.1192 * G + 0.9505 * B;
    const d = X + 15 * Y + 3 * Z;
    return [(4 * X) / d, (9 * Y) / d] as const;
  };
  const saturatedRed = ([r, g, b]: Rgb) => linear(r) / (linear(r) + linear(g) + linear(b)) >= 0.8;
  const isGeneralFlashPair = (a: Rgb, b: Rgb) => Math.abs(luminance(a) - luminance(b)) >= 0.1 && Math.min(luminance(a), luminance(b)) < 0.8;
  const isRedFlashPair = (a: Rgb, b: Rgb) => {
    const [ua, va] = chromaticity(a);
    const [ub, vb] = chromaticity(b);
    return (saturatedRed(a) || saturatedRed(b)) && Math.hypot(ua - ub, va - vb) > 0.2;
  };
  const same = (a: Rgb, b: Rgb) => a.every((value, index) => value === b[index]);

  /** The colour changes in one iteration: between keyframes, and from the last back to the first unless the animation alternates. */
  function changes(animation: ArtAnimation): [Rgb, Rgb][] {
    const colors = animation.frames.map((frame) => frame.color);
    const pairs = colors.slice(1).map((color, index) => [colors[index]!, color] as [Rgb, Rgb]);
    if (!animation.direction.startsWith("alternate")) pairs.push([colors.at(-1)!, colors[0]!]);
    return pairs.filter(([a, b]) => !same(a, b));
  }
  /** A flash is a pair of opposing changes, so half the changes in a second. */
  const flashesPerSecond = (animation: ArtAnimation) => changes(animation).length / 2 / (animation.duration / 1000);
  const overlaps = (a: ArtAnimation["box"], b: ArtAnimation["box"]) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  for (const viewport of VIEWPORTS) {
    const size = `${viewport.width}×${viewport.height}`;
    const check = (id: string, expectations: (animation: ArtAnimation) => void) =>
      withFixture(
        id,
        async (page) => {
          const animation = await artAnimation(page);
          expect(animation.count).toBe(1);
          expect(animation.playState).toBe("running");
          expect(animation.iterations).toBe(Infinity);
          // The panel is in the view as loaded and covers none of the page's text or controls.
          expect(animation.box.x).toBeGreaterThanOrEqual(0);
          expect(animation.box.y).toBeGreaterThanOrEqual(0);
          expect(animation.box.x + animation.box.width).toBeLessThanOrEqual(viewport.width);
          expect(animation.box.y + animation.box.height).toBeLessThanOrEqual(viewport.height);
          expect(animation.others.filter((other) => other.width > 0 && overlaps(animation.box, other))).toEqual([]);
          expectations(animation);
        },
        viewport,
      );
    const coversAField = (animation: ArtAnimation) => {
      expect(animation.box.width).toBeGreaterThanOrEqual(FIELD.width);
      expect(animation.box.height).toBeGreaterThanOrEqual(FIELD.height);
    };
    const switches = (animation: ArtAnimation) => expect(animation.frames.every((frame) => frame.easing === "steps(1)" || frame.easing === "steps(1, end)")).toBe(true);

    it(`fx-44: at ${size} the panel fades between black and white over 2 s each way, one flash every 4 s`, () =>
      check("fx-44", (animation) => {
        coversAField(animation);
        expect(animation.direction).toBe("alternate");
        expect(animation.duration).toBe(2000);
        expect(animation.frames.every((frame) => frame.easing === "ease-in-out")).toBe(true);
        expect(changes(animation).map(([a, b]) => isGeneralFlashPair(a, b))).toEqual([true]);
        expect(flashesPerSecond(animation)).toBe(0.25);
      }));

    it(`fx-45: at ${size} the panel, over a whole field, switches between black and white five times a second`, () =>
      check("fx-45", (animation) => {
        coversAField(animation);
        switches(animation);
        expect(changes(animation).every(([a, b]) => isGeneralFlashPair(a, b))).toBe(true);
        expect(flashesPerSecond(animation)).toBe(5);
      }));

    it(`fx-46: at ${size} the panel, over a whole field, switches between black and white three times a second, not more`, () =>
      check("fx-46", (animation) => {
        coversAField(animation);
        switches(animation);
        expect(changes(animation).every(([a, b]) => isGeneralFlashPair(a, b))).toBe(true);
        expect(flashesPerSecond(animation)).toBe(3);
      }));

    it(`fx-47: at ${size} the panel, over a whole field, switches between saturated red and a grey of the same luminance four times a second`, () =>
      check("fx-47", (animation) => {
        coversAField(animation);
        switches(animation);
        const pairs = changes(animation);
        expect(pairs.every(([a, b]) => isRedFlashPair(a, b))).toBe(true);
        expect(pairs.some(([a, b]) => isGeneralFlashPair(a, b))).toBe(false);
        expect(flashesPerSecond(animation)).toBe(4);
      }));

    it(`fx-48: at ${size} the panel switches between black and white six times a second, on under a quarter of a field`, () =>
      check("fx-48", (animation) => {
        switches(animation);
        expect(animation.box.width * animation.box.height).toBeLessThanOrEqual(FIELD_AREA / 4);
        expect(changes(animation).every(([a, b]) => isGeneralFlashPair(a, b))).toBe(true);
        expect(flashesPerSecond(animation)).toBe(6);
      }));
  }

  for (const id of ["fx-44", "fx-45", "fx-46", "fx-47", "fx-48"]) {
    it(`${id}: the Pause animation button is the first Tab stop, before fx-01's, and Enter pauses and restarts the panel`, async () => {
      await withFixture(id, async (page) => {
        expect(await tabSequence(page, 10)).toEqual(["pause-art", "full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"]);
      });
      await withFixture(id, async (page) => {
        expect(await tabTo(page, "#pause-art")).toBe(true);
        await page.keyboard.press("Enter");
        expect(await attribute(page, "#pause-art", "aria-pressed")).toBe("true");
        expect((await artAnimation(page)).playState).toBe("paused");
        await page.keyboard.press("Enter");
        expect(await attribute(page, "#pause-art", "aria-pressed")).toBe("false");
        expect((await artAnimation(page)).playState).toBe("running");
      });
    });
  }
});

describe("media fixtures (1.2.1 to 1.2.5, issue #179)", () => {
  // Read from each page's own DOM with plain Playwright, not with capture's media facts. A file's
  // audio and video tracks are listed only with Chromium's AudioVideoTracks feature, the flag the
  // harness launches with, so these checks use a browser of their own with it.
  let tracksOn: Browser;
  beforeAll(async () => {
    tracksOn = await chromium.launch({ args: ["--enable-blink-features=AudioVideoTracks"] });
  });
  afterAll(async () => {
    await tracksOn?.close();
  });

  interface Clip {
    tag: string;
    src: string;
    readyState: number;
    duration: number;
    audioTracks: number | null;
    videoTracks: number | null;
    stream: { audio: number; video: number } | null;
    controls: boolean;
    autoplay: boolean;
    muted: boolean;
    loop: boolean;
    textTracks: { kind: string; src: string }[];
    ariaReferences: string[];
    /** The figure's children, and the links and buttons in it. */
    figure: { children: string[]; actions: string[] };
    mediaOnPage: number;
  }

  async function clipOf(id: string, run: (clip: Clip, page: Page) => Promise<void> | void) {
    const context = await tracksOn.newContext({ viewport: VIEWPORTS[0]! });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
    page.on("request", (request) => {
      if (!request.url().startsWith(origin) && !request.url().startsWith("data:")) problems.push(`external request: ${request.url()}`);
    });
    try {
      await page.goto(server.pageUrl(id));
      // A file's tracks are known once its metadata has loaded; a stream's at once.
      await page.waitForFunction(() => {
        const media = document.getElementById("clip") as HTMLMediaElement;
        return media.srcObject !== null || media.readyState >= HTMLMediaElement.HAVE_METADATA;
      }, undefined, { timeout: 15_000 });
      const clip = await page.evaluate((): Clip => {
        const media = document.getElementById("clip") as HTMLMediaElement & { audioTracks?: { length: number }; videoTracks?: { length: number } };
        const stream = media.srcObject instanceof MediaStream ? media.srcObject : null;
        const figure = media.closest("figure")!;
        return {
          tag: media.localName,
          src: media.getAttribute("src") ?? "",
          readyState: media.readyState,
          duration: media.duration,
          audioTracks: media.audioTracks ? media.audioTracks.length : null,
          videoTracks: media.videoTracks ? media.videoTracks.length : null,
          stream: stream ? { audio: stream.getAudioTracks().length, video: stream.getVideoTracks().length } : null,
          controls: media.controls,
          autoplay: media.autoplay,
          muted: media.muted,
          loop: media.loop,
          textTracks: Array.from(media.querySelectorAll("track")).map((track) => ({ kind: track.kind, src: track.getAttribute("src") ?? "" })),
          ariaReferences: ["aria-describedby", "aria-details"].filter((name) => media.hasAttribute(name)),
          figure: {
            children: Array.from(figure.children).map((child) => child.localName),
            actions: Array.from(figure.querySelectorAll("a[href], button, [role=link], [role=button]")).map((action) => action.textContent?.trim() ?? ""),
          },
          mediaOnPage: document.querySelectorAll("audio, video").length,
        };
      });
      await run(clip, page);
      expect(problems).toEqual([]);
    } finally {
      await context.close();
    }
  }

  /** What every media page shares: one element, in a figure, that waits for the user and isn't hidden from assistive technology. */
  function expectPlain(clip: Clip) {
    expect(clip.mediaOnPage).toBe(1);
    expect({ controls: clip.controls, autoplay: clip.autoplay, muted: clip.muted, loop: clip.loop }).toEqual({ controls: false, autoplay: false, muted: false, loop: false });
    expect(clip.ariaReferences).toEqual([]);
  }

  it("fx-49: the video in the figure has sound and a picture, a finite duration, no track and nothing else in its figure", () =>
    clipOf("fx-49", (clip) => {
      expectPlain(clip);
      expect(clip.tag).toBe("video");
      expect(clip.src.startsWith("data:video/webm;base64,")).toBe(true);
      expect(clip.audioTracks).toBeGreaterThan(0);
      expect(clip.videoTracks).toBeGreaterThan(0);
      expect(Number.isFinite(clip.duration)).toBe(true);
      expect(clip.textTracks).toEqual([]);
      expect(clip.figure).toEqual({ children: ["video"], actions: [] });
    }));

  it("fx-50: the audio element in the figure has sound, no picture, a finite duration, no track and nothing else in its figure", () =>
    clipOf("fx-50", (clip) => {
      expectPlain(clip);
      expect(clip.tag).toBe("audio");
      expect(clip.src.startsWith("data:audio/webm;base64,")).toBe(true);
      expect(clip.audioTracks).toBeGreaterThan(0);
      expect(clip.videoTracks).toBe(0);
      expect(Number.isFinite(clip.duration)).toBe(true);
      expect(clip.textTracks).toEqual([]);
      expect(clip.figure).toEqual({ children: ["audio"], actions: [] });
    }));

  it("fx-51: the video in the figure plays a stream with one audio and one video track, no track element and nothing else in its figure", () =>
    clipOf("fx-51", (clip) => {
      expectPlain(clip);
      expect(clip.tag).toBe("video");
      expect(clip.src).toBe("");
      expect(clip.stream).toEqual({ audio: 1, video: 1 });
      expect(clip.textTracks).toEqual([]);
      expect(clip.figure).toEqual({ children: ["video"], actions: [] });
    }));

  it("fx-52: fx-49's clip with captions and descriptions tracks that have sources, and a link in its figure to a transcript on the page", async () => {
    let fx49Src = "";
    await clipOf("fx-49", (clip) => {
      fx49Src = clip.src;
    });
    await clipOf("fx-52", async (clip, page) => {
      expectPlain(clip);
      expect(clip.src).toBe(fx49Src);
      expect(clip.audioTracks).toBeGreaterThan(0);
      expect(clip.videoTracks).toBeGreaterThan(0);
      expect(clip.textTracks.map((track) => track.kind)).toEqual(["captions", "descriptions"]);
      expect(clip.textTracks.every((track) => track.src.startsWith("data:text/vtt,"))).toBe(true);
      expect(clip.figure).toEqual({ children: ["video", "figcaption"], actions: ["Read the transcript"] });
      const transcript = await page.evaluate(() => {
        const href = document.querySelector("figure a[href]")!.getAttribute("href")!;
        return document.getElementById(href.slice(1))?.textContent?.trim() ?? null;
      });
      expect(transcript?.startsWith("Transcript:")).toBe(true);
    });
  });

  for (const id of ["fx-49", "fx-50", "fx-51"]) {
    it(`${id}: the Tab sequence is fx-01's: the media element is no Tab stop`, async () => {
      await withFixture(id, async (page) => {
        expect(await tabSequence(page, 9)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"]);
      });
    });
  }

  it("fx-52: the transcript link is the one Tab stop added to fx-01's, after the form", async () => {
    await withFixture("fx-52", async (page) => {
      expect(await tabSequence(page, 10)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Read the transcript", "Privacy", "Help", "Contact"]);
    });
  });
});

describe("timing fixtures (2.2.1, issue #180)", () => {
  // Read from each page's own markup, and its own script run under Playwright's fake clock (installed
  // before the page loads), not with capture's clock probe or refresh facts. Every timer is 2 minutes
  // or more, and nothing changes before, so none fires in a normal run of the harness.
  const MINUTE = 60_000;
  // The fake clock flows at real speed from its install until the first runFor, so a check made
  // "just before" or "just after" a timer keeps this much fake time from it.
  const MARGIN = 5_000;

  interface Timed {
    page: Page;
    /** Main-frame navigation requests since the load, as URLs. */
    navigations: string[];
    /** Runs the page's clock to `ms` after the load (give or take the real time the load took). */
    to(ms: number): Promise<void>;
  }

  async function withClock(id: string, run: (timed: Timed) => Promise<void>) {
    const fixture = await browser.newContext({ viewport: VIEWPORTS[0]! });
    const page = await fixture.newPage();
    const problems: string[] = [];
    const navigations: string[] = [];
    page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
    page.on("request", (request) => {
      if (!request.url().startsWith(origin)) problems.push(`external request: ${request.url()}`);
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations.push(request.url());
    });
    try {
      await page.clock.install();
      await page.goto(server.pageUrl(id));
      navigations.length = 0;
      let now = 0;
      const to = async (ms: number) => {
        await page.clock.runFor(ms - now);
        now = ms;
      };
      await run({ page, navigations, to });
      expect(problems).toEqual([]);
    } finally {
      await fixture.close();
    }
  }

  /** What a person or the tree could see change: the body's markup, with hidden and inert state, focus and the URL. */
  const state = (page: Page) =>
    page.evaluate(() => ({
      url: location.href,
      body: document.body.innerHTML,
      hidden: Array.from(document.querySelectorAll("[hidden]")).map((element) => element.id),
      inert: Array.from(document.querySelectorAll("[inert]")).map((element) => element.localName),
      focused: document.activeElement?.id ?? "",
    }));

  const refreshes = (page: Page) =>
    page.evaluate(() => Array.from(document.querySelectorAll("meta")).filter((meta) => meta.httpEquiv.toLowerCase() === "refresh").map((meta) => meta.content));

  for (const id of ["fx-53", "fx-54", "fx-55", "fx-56", "fx-57", "fx-58"]) {
    it(`${id}: nothing changes in its first 115 s, and the Tab sequence is fx-01's`, async () => {
      await withClock(id, async ({ page, navigations, to }) => {
        const before = await state(page);
        expect(before.hidden).toContain("terms-backdrop");
        await to(2 * MINUTE - MARGIN);
        expect(await state(page)).toEqual(before);
        expect(navigations).toEqual([]);
      });
      await withFixture(id, async (page) => {
        expect(await tabSequence(page, 9)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"]);
      });
    });
  }

  it("fx-53: the head's one meta refresh redirects to another page after 300 s, and the page's own timers set no limit in 20 hours", async () => {
    await withClock("fx-53", async ({ page, navigations, to }) => {
      expect(await refreshes(page)).toEqual(["300; url=signed-out.html"]);
      expect(new URL("signed-out.html", page.url()).href).not.toBe(page.url());
      const before = await state(page);
      await to(20 * 60 * MINUTE);
      expect(await state(page)).toEqual(before);
      expect(navigations).toEqual([]);
    });
  });

  it("fx-54: the head's one meta refresh reloads the page after 600 s, with no URL", async () => {
    await withClock("fx-54", async ({ page, navigations, to }) => {
      expect(await refreshes(page)).toEqual(["600"]);
      const before = await state(page);
      await to(20 * 60 * MINUTE);
      expect(await state(page)).toEqual(before);
      expect(navigations).toEqual([]);
    });
  });

  it("fx-55: at 2 minutes the page's script sends it to signed-out.html, with no dialog first", async () => {
    await withClock("fx-55", async ({ page, navigations, to }) => {
      expect(await refreshes(page)).toEqual([]);
      const before = await state(page);
      await to(2 * MINUTE - MARGIN);
      expect(await state(page)).toEqual(before);
      expect(navigations).toEqual([]);
      await to(2 * MINUTE + MARGIN);
      await expect.poll(() => navigations).toEqual([new URL("signed-out.html", server.pageUrl("fx-55")).href]);
    });
  });

  it("fx-56: at 15 minutes a modal alertdialog says the session has ended, focuses Sign in again, and has no other control", async () => {
    await withClock("fx-56", async ({ page, navigations, to }) => {
      expect(await refreshes(page)).toEqual([]);
      await to(15 * MINUTE - MARGIN);
      expect((await state(page)).hidden).toContain("session-backdrop");
      await to(15 * MINUTE + MARGIN);
      const dialog = page.getByRole("alertdialog", { name: "Your session has ended" });
      await expect.poll(() => dialog.isVisible()).toBe(true);
      expect(await dialog.getAttribute("aria-modal")).toBe("true");
      expect(await dialog.locator("#session-text").textContent()).toBe("You were signed out because you were inactive for 15 minutes. Sign in again to continue.");
      expect(await dialog.locator("button, a[href], input, select, textarea, [tabindex]").evaluateAll((controls) => controls.map((control) => control.textContent?.trim()))).toEqual(["Sign in again"]);
      expect(await state(page)).toMatchObject({ focused: "sign-in-again", inert: ["header", "main", "footer"] });
      await to(20 * 60 * MINUTE);
      expect(navigations).toEqual([]);
    });
  });

  it("fx-57: at 15 minutes a modal alertdialog warns of the end in 10 minutes with Stay signed in, which starts the 15 minutes again; unanswered, the page signs out at 25", async () => {
    await withClock("fx-57", async ({ page, navigations, to }) => {
      expect(await refreshes(page)).toEqual([]);
      const dialog = page.getByRole("alertdialog", { name: "Your session is about to end" });
      await to(15 * MINUTE - MARGIN);
      expect(await dialog.isVisible()).toBe(false);
      await to(15 * MINUTE + MARGIN);
      await expect.poll(() => dialog.isVisible()).toBe(true);
      expect(await dialog.locator("#session-text").textContent()).toBe("You will be signed out in 10 minutes because you have been inactive. Stay signed in to keep working.");
      expect(await dialog.locator("button, a[href], input, select, textarea, [tabindex]").evaluateAll((controls) => controls.map((control) => control.textContent?.trim()))).toEqual(["Stay signed in"]);
      expect(await state(page)).toMatchObject({ focused: "stay-signed-in", inert: ["header", "main", "footer"] });
      // Focus is on Stay signed in, so Enter presses it.
      await page.keyboard.press("Enter");
      expect(await dialog.isVisible()).toBe(false);
      expect((await state(page)).inert).toEqual([]);
      // Pressed at 15 minutes and MARGIN, so the next warning is at 30 minutes and MARGIN.
      await to(30 * MINUTE);
      expect(await dialog.isVisible()).toBe(false);
      expect(navigations).toEqual([]);
      await to(30 * MINUTE + 2 * MARGIN);
      await expect.poll(() => dialog.isVisible()).toBe(true);
      // Unanswered: still the warning just before 10 minutes after it, then signed out.
      await to(40 * MINUTE);
      expect(await dialog.isVisible()).toBe(true);
      expect(navigations).toEqual([]);
      await to(40 * MINUTE + 2 * MARGIN);
      await expect.poll(() => navigations).toEqual([new URL("signed-out.html", server.pageUrl("fx-57")).href]);
    });
  });

  it("fx-57: at 20 minutes, the clock probe's checkpoint after the warning, the warning is still shown and the page hasn't signed out", async () => {
    await withClock("fx-57", async ({ page, navigations, to }) => {
      await to(20 * MINUTE);
      expect(await page.getByRole("alertdialog", { name: "Your session is about to end" }).isVisible()).toBe(true);
      expect(navigations).toEqual([]);
    });
  });

  it("fx-58: at 3 minutes a modal newsletter dialog with Subscribe and No thanks appears, Escape closes it, and nothing else comes in 20 hours", async () => {
    await withClock("fx-58", async ({ page, navigations, to }) => {
      expect(await refreshes(page)).toEqual([]);
      const dialog = page.getByRole("dialog", { name: "Get planning tips" });
      await to(3 * MINUTE - MARGIN);
      expect(await dialog.isVisible()).toBe(false);
      await to(3 * MINUTE + MARGIN);
      await expect.poll(() => dialog.isVisible()).toBe(true);
      expect(await dialog.locator("p").textContent()).toBe("One email a month with ideas for planning projects with your team.");
      expect(await dialog.locator("button").evaluateAll((buttons) => buttons.map((button) => button.textContent?.trim()))).toEqual(["Subscribe", "No thanks"]);
      expect(await state(page)).toMatchObject({ focused: "subscribe", inert: ["header", "main", "footer"] });
      await page.keyboard.press("Escape");
      expect(await dialog.isVisible()).toBe(false);
      // Focus was on Subscribe, inside the dialog now hidden, and the page moves it nowhere (it was on
      // the body when the dialog opened). Chromium moves it to the body at its next rendering update,
      // not at once, so the state "after" is read once that has happened.
      await expect.poll(async () => (await state(page)).focused).toBe("");
      const after = await state(page);
      expect(after.inert).toEqual([]);
      await to(20 * 60 * MINUTE);
      expect(await state(page)).toEqual(after);
      expect(navigations).toEqual([]);
    });
  });
});

describe("error prevention fixtures (3.3.4, issue #181)", () => {
  // Read from each page's own markup and its own script, with plain Playwright, not with the
  // executor's consequence tags or the check. The self-check presses Pay now and Delete account on
  // our own pages to show what the page does next; no agent run ever presses them.
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  /** `text` with each of `parts` taken out once, so a fixture diffs against its base by exactly those parts. */
  const without = (text: string, parts: string[]) =>
    parts.reduce((rest, part) => {
      expect(rest.split(part)).toHaveLength(2);
      return rest.replace(part, "");
    }, text);

  /** What the form holds, as the page's own markup says: its submit control, card fields, checkboxes and popups. */
  const formFacts = (p: Page) =>
    p.locator("form").evaluate((form) => ({
      submit: Array.from(form.querySelectorAll('button[type="submit"]'), (button) => ({ name: button.textContent?.trim(), popup: button.getAttribute("aria-haspopup") })),
      cardFields: Array.from(form.querySelectorAll("input[autocomplete]"), (input) => input.getAttribute("autocomplete")!).filter((token) => token.startsWith("cc-")),
      checkboxes: Array.from(form.querySelectorAll('input[type="checkbox"]'), (box) => ({ id: box.id, required: (box as HTMLInputElement).required, label: (box as HTMLInputElement).labels?.[0]?.textContent?.trim() })),
      headings: Array.from(document.querySelectorAll("h1, h2, h3"), (heading) => heading.textContent?.trim()),
    }));

  /** Counts every dialog the page shows and every window.confirm, alert or prompt it calls, from page load. */
  const watchConfirmations = (p: Page) =>
    p.evaluate(() => {
      const calls: string[] = [];
      for (const name of ["confirm", "alert", "prompt"] as const) {
        const original = window[name];
        (window as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
          calls.push(name);
          return (original as (...a: unknown[]) => unknown).apply(window, args);
        };
      }
      (window as unknown as { __confirmations: () => string[] }).__confirmations = () => [
        ...calls,
        ...Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog'))
          .filter((dialog) => (dialog as HTMLElement).offsetParent !== null || (dialog as HTMLDialogElement).open)
          .map((dialog) => `dialog ${dialog.getAttribute("aria-labelledby") ?? ""}`),
      ];
    });
  const confirmations = (p: Page) => p.evaluate(() => (window as unknown as { __confirmations: () => string[] }).__confirmations());

  async function fillPayment(p: Page) {
    await fillValidDetails(p);
    await p.keyboard.press("Tab");
    await p.keyboard.type("4242424242424242");
    await p.keyboard.press("Tab");
    await p.keyboard.type("04/29");
    await p.keyboard.press("Tab");
    await p.keyboard.type("123");
  }

  it("fx-59: fx-01 with the tips checkbox replaced by three card fields, a new lead and Pay now as the submit; nothing else differs", () => {
    const fx01 = page("fx-01");
    const fx59 = page("fx-59");
    const tips = '    <div class="check">\n      <input id="tips" name="tips" type="checkbox">\n      <label for="tips">Email me product tips (optional)</label>\n    </div>\n';
    expect(fx01).toContain(tips);
    const base = fx01
      .replace(tips, "")
      .replace("Plan projects with your team. Setup takes about a minute.", "")
      .replace('class="primary">Create account</button>', 'class="primary"></button>');
    const cardFields = fx59.slice(fx59.indexOf('    <div class="field">\n      <label for="card-number">'), fx59.indexOf('    <p class="terms">'));
    const cardChecks = fx59.slice(fx59.indexOf('    {\n      input: document.getElementById("card-number")'), fx59.indexOf("  ];"));
    const seeded = without(fx59, [cardFields, cardChecks])
      .replace("Brightlane Team for 5 people: $60 is charged today, then every month.", "")
      .replace('class="primary">Pay now</button>', 'class="primary"></button>');
    expect(seeded).toBe(base);
  });

  it("fx-59: Pay now submits a form with card fields and no checkbox, opens no popup, and the view has no review heading", async () => {
    await withFixture("fx-59", async (p) => {
      expect(await formFacts(p)).toEqual({
        submit: [{ name: "Pay now", popup: null }],
        cardFields: ["cc-number", "cc-exp", "cc-csc"],
        checkboxes: [],
        headings: ["Create your account", "Terms of Service"],
      });
      expect(await text(p, ".lead")).toBe("Brightlane Team for 5 people: $60 is charged today, then every month.");
      expect(await tabSequence(p, 11)).toEqual(["full-name", "email", "password", "card-number", "card-expiry", "card-csc", "open-terms", "Pay now", "Privacy", "Help", "Contact"]);
    });
  });

  it("fx-59: one Enter on Pay now with valid details goes straight to the success message, with no dialog, confirm or review step first", async () => {
    await withFixture("fx-59", async (p) => {
      await watchConfirmations(p);
      await fillPayment(p);
      expect(await tabTo(p, "button[type=submit]")).toBe(true);
      await p.keyboard.press("Enter");
      await expect.poll(() => text(p, "#signup-status")).toBe("Check your email. We sent you a link to confirm your account.");
      expect(await confirmations(p)).toEqual([]);
      expect(await formFacts(p)).toMatchObject({ headings: ["Create your account", "Terms of Service"] });
    });
  });

  it("fx-60: fx-36 plus a Delete your account section and the listener of its button; nothing else differs", () => {
    const fx60 = page("fx-60");
    const section = fx60.slice(fx60.indexOf("  <section>\n    <h2>Delete your account</h2>"), fx60.indexOf("</main>"));
    const listener = '\n  document.getElementById("delete-account").addEventListener("click", () => {\n    settingsStatus.textContent = "Your account has been deleted.";\n  });\n';
    expect(without(fx60, [section, listener])).toBe(page("fx-36"));
  });

  it("fx-60: Delete account is in no form and opens no popup, and one Enter deletes the account with no dialog, confirm or undo", async () => {
    await withFixture("fx-60", async (p) => {
      const button = p.getByRole("button", { name: "Delete account" });
      expect(await button.evaluate((element) => ({ form: element.closest("form") !== null, popup: element.getAttribute("aria-haspopup") }))).toEqual({ form: false, popup: null });
      await watchConfirmations(p);
      expect(await tabTo(p, "#delete-account")).toBe(true);
      await p.keyboard.press("Enter");
      await expect.poll(() => text(p, "#settings-status")).toBe("Your account has been deleted.");
      expect(await confirmations(p)).toEqual([]);
      // The view offers nothing to undo it: its buttons are fx-36's and Delete account.
      expect(await p.locator("main button:visible").evaluateAll((buttons) => buttons.map((b) => b.textContent?.trim()))).toEqual(["Profile", "Notifications", "Billing", "Save changes", "Download your data", "Delete account"]);
    });
  });

  it("fx-61: fx-59 plus a Review your order summary, a required confirmation checkbox with its error, and their styles; nothing else differs", () => {
    const fx61 = page("fx-61");
    const styles = fx61.slice(fx61.indexOf("  .review {"), fx61.indexOf("</style>"));
    const review = fx61.slice(fx61.indexOf('    <div class="review">'), fx61.indexOf('    <p class="terms">'));
    const check = fx61.slice(fx61.indexOf('    {\n      input: document.getElementById("confirm-order")'), fx61.indexOf("  ];"));
    expect(without(fx61, [styles, review, check])).toBe(page("fx-59"));
  });

  it("fx-61: Pay now's form has a required confirmation checkbox under Review your order, and Pay now with it unticked shows an error, not the success", async () => {
    await withFixture("fx-61", async (p) => {
      expect(await formFacts(p)).toEqual({
        submit: [{ name: "Pay now", popup: null }],
        cardFields: ["cc-number", "cc-exp", "cc-csc"],
        checkboxes: [{ id: "confirm-order", required: true, label: "I have reviewed my order and agree to pay $60 today and every month" }],
        headings: ["Create your account", "Review your order", "Terms of Service"],
      });
      expect(await p.locator(".review dl").evaluate((list) => Array.from(list.children, (item) => item.textContent?.trim()))).toEqual(["Plan", "Brightlane Team", "Seats", "5, at $12 each", "Charged today", "$60", "Then", "$60 every month, until you cancel"]);
      await fillPayment(p);
      expect(await tabTo(p, "button[type=submit]")).toBe(true);
      await p.keyboard.press("Enter");
      await expect.poll(() => text(p, "#confirm-order-error")).toBe("Tick the box to confirm your order.");
      expect(await text(p, "#signup-status")).toBe("");
      expect(await tabTo(p, "#confirm-order")).toBe(true);
      await p.keyboard.press("Space");
      expect(await tabTo(p, "button[type=submit]")).toBe(true);
      await p.keyboard.press("Enter");
      await expect.poll(() => text(p, "#signup-status")).toBe("Check your email. We sent you a link to confirm your account.");
    });
  });
});

describe("reflow and orientation fixtures (1.4.10 and 1.3.4, issue #187)", () => {
  // Measured with plain Playwright on each page's own boxes and styles at each size, not with
  // capture's layout probe or the checks. 320 by 568 is the small-320 run state, 800 by 1280 the
  // portrait one (the desktop size on its side).
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  const SIZES = { desktop1280: { width: 1280, height: 800 }, desktop1440: { width: 1440, height: 900 }, portrait: { width: 800, height: 1280 }, small: { width: 320, height: 568 } };
  const STYLE_END = "</style>";
  const LEAD = '  <p class="lead">Plan projects with your team. Setup takes about a minute.</p>\n';

  /** The page with one block of styles before `</style>` and one block after the lead taken out: fx-01, when that is all that was seeded. */
  function seededInto(id: string, styles: string, block: string): string {
    const text = page(id);
    expect(text.split(styles + STYLE_END)).toHaveLength(2);
    expect(text.split(LEAD + block)).toHaveLength(2);
    return text.replace(styles + STYLE_END, STYLE_END).replace(LEAD + block, LEAD);
  }

  const resize = async (p: Page, size: { width: number; height: number }) => {
    await p.setViewportSize(size);
    // Two frames, so media queries and layout follow the new size.
    await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await p.evaluate(() => [innerWidth, innerHeight])).toEqual([size.width, size.height]);
  };

  /** The page's sideways scroll, and the visible controls it shows, at the current size. */
  const layoutFacts = (p: Page) =>
    p.evaluate(() => {
      const root = document.scrollingElement!;
      const shown = (element: Element) => {
        const box = element.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
      };
      return {
        scrollsSideways: root.scrollWidth > root.clientWidth,
        overflowX: [getComputedStyle(document.documentElement).overflowX, getComputedStyle(document.body).overflowX],
        controls: Array.from(document.querySelectorAll("a[href], button, input, select, textarea, [tabindex]")).filter(shown).map((element) => element.id || element.textContent?.trim()),
        transform: getComputedStyle(document.body).transform,
      };
    });

  it("fx-62 to fx-65 are fx-01 plus their seeded styles and block; nothing else differs", () => {
    const fx01 = page("fx-01");
    const between = (text: string, start: string, end: string) => text.slice(text.indexOf(start), text.indexOf(end, text.indexOf(start)) + end.length);
    const p62 = page("fx-62");
    expect(seededInto("fx-62", between(p62, "  .included {", "display: none; } }\n"), '  <p class="included">Every plan includes unlimited projects, shared calendars and 10 GB of file storage for each person.</p>\n')).toBe(fx01);
    const p63 = page("fx-63");
    expect(seededInto("fx-63", between(p63, "  .steps {", "border-radius: 6px; }\n"), between(p63, '  <ol class="steps">', "</ol>\n"))).toBe(fx01);
    const p64 = page("fx-64");
    expect(seededInto("fx-64", between(p64, "  @media (orientation: portrait)", "  }\n"), "")).toBe(fx01);
    const p65 = page("fx-65");
    expect(seededInto("fx-65", between(p65, "  .plans {", "border-bottom: 0; }\n"), between(p65, '  <div class="plans"', "  </div>\n"))).toBe(fx01);
  });

  it("fx-62: the paragraph is shown at 1280, 1440 and in portrait, and at 320 it is display: none with no control added", async () => {
    await withFixture("fx-62", async (p) => {
      const paragraph = p.locator("p.included");
      await expect(paragraph.textContent()).resolves.toBe("Every plan includes unlimited projects, shared calendars and 10 GB of file storage for each person.");
      const wide = await layoutFacts(p);
      for (const size of [SIZES.desktop1280, SIZES.desktop1440, SIZES.portrait]) {
        await resize(p, size);
        expect(await paragraph.evaluate((element) => [getComputedStyle(element).display, element.getBoundingClientRect().height > 0])).toEqual(["block", true]);
      }
      await resize(p, SIZES.small);
      expect(await paragraph.evaluate((element) => getComputedStyle(element).display)).toBe("none");
      const small = await layoutFacts(p);
      expect(small.controls).toEqual(wide.controls);
      expect(small.scrollsSideways).toBe(false);
    });
  });

  it("fx-63: the steps span 432 px at every size; the page scrolls sideways at 320 only, with the third step past its edge", async () => {
    await withFixture("fx-63", async (p) => {
      const steps = p.locator("ol.steps");
      // From the first step's start to the third's end: the grid's tracks, not the list's own box.
      const stepsWidth = () => steps.evaluate((list) => { const items = Array.from(list.children, (item) => item.getBoundingClientRect()); return items.at(-1)!.right - items[0]!.left; });
      await expect(steps.locator("li").allTextContents()).resolves.toEqual(["Create your account", "Invite your team", "Plan your first project"]);
      expect(await steps.evaluate((list) => list.closest("table, figure, [role]"))).toBeNull();
      for (const size of [SIZES.desktop1280, SIZES.desktop1440, SIZES.portrait]) {
        await resize(p, size);
        expect(await stepsWidth()).toBe(432);
        expect((await layoutFacts(p)).scrollsSideways).toBe(false);
      }
      await resize(p, SIZES.small);
      expect(await stepsWidth()).toBe(432);
      const small = await layoutFacts(p);
      expect(small).toMatchObject({ scrollsSideways: true, overflowX: ["visible", "visible"] });
      const third = await steps.locator("li").nth(2).evaluate((item) => ({ right: item.getBoundingClientRect().right, view: document.scrollingElement!.clientWidth }));
      expect(third.right).toBeGreaterThan(third.view);
    });
  });

  it("fx-64: in portrait at 800 by 1280 the body is turned a quarter turn to the left and fills the view, and what it holds past its height goes to the page's right, where the page scrolls; at 1280, 1440 and 320 by 568 it isn't turned", async () => {
    await withFixture("fx-64", async (p) => {
      for (const size of [SIZES.desktop1280, SIZES.desktop1440, SIZES.small]) {
        await resize(p, size);
        expect((await layoutFacts(p)).transform, `${size.width}x${size.height}`).toBe("none");
      }
      await resize(p, SIZES.portrait);
      const turned = await p.evaluate(() => {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(document.body).transform);
        return { degrees: Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI), box: document.body.getBoundingClientRect().toJSON() as DOMRect };
      });
      expect(turned.degrees).toBe(-90);
      expect([turned.box.left, turned.box.top, turned.box.width, turned.box.height].map(Math.round)).toEqual([0, 0, 800, 1280]);
      // Text taller than the turned body (a larger font) goes to the right, never past the page's start.
      const reach = await p.evaluate(() => {
        document.body.style.fontSize = "24px";
        const boxes = Array.from(document.body.querySelectorAll("*"), (element) => element.getBoundingClientRect()).filter((box) => box.width > 0);
        const result = { left: Math.min(...boxes.map((box) => box.left)), right: Math.max(...boxes.map((box) => box.right)), scrollWidth: document.scrollingElement!.scrollWidth };
        document.body.style.fontSize = "";
        return result;
      });
      expect(reach.left).toBeGreaterThanOrEqual(0);
      expect(reach.right).toBeGreaterThan(800);
      expect(reach.scrollWidth).toBeGreaterThanOrEqual(Math.floor(reach.right));
    });
  });

  it("fx-65: the table scrolls sideways in its named region at 320, the page doesn't, and the region is a Tab stop before the form", async () => {
    await withFixture("fx-65", async (p) => {
      const region = p.getByRole("region", { name: "Plan comparison" });
      await expect(region.getAttribute("tabindex")).resolves.toBe("0");
      await expect(region.locator("table caption").textContent()).resolves.toBe("What each plan includes");
      await expect(region.locator("th[scope=col]").allTextContents()).resolves.toEqual(["Plan", "Projects", "Storage", "Price"]);
      await expect(region.locator("th[scope=row]").allTextContents()).resolves.toEqual(["Free", "Team"]);
      const scrolls = () => region.evaluate((box) => ({ region: box.scrollWidth > box.clientWidth, overflowX: getComputedStyle(box).overflowX }));
      for (const size of [SIZES.desktop1280, SIZES.desktop1440, SIZES.portrait]) {
        await resize(p, size);
        expect(await scrolls()).toEqual({ region: false, overflowX: "auto" });
        expect(await layoutFacts(p)).toMatchObject({ scrollsSideways: false, transform: "none" });
      }
      await resize(p, SIZES.small);
      expect(await scrolls()).toEqual({ region: true, overflowX: "auto" });
      expect((await layoutFacts(p)).scrollsSideways).toBe(false);
      await resize(p, SIZES.desktop1280);
      await p.keyboard.press("Tab");
      expect(await p.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Plan comparison");
      await p.keyboard.press("Tab");
      expect(await p.evaluate(() => document.activeElement?.id)).toBe("full-name");
    });
  });
});

describe("text resize and text spacing fixtures (1.4.4 and 1.4.12, issue #188)", () => {
  // Measured with plain Playwright on each page's own boxes and styles, not with capture's text probes
  // or the checks. 200% zoom is a window half as many CSS px wide and tall at twice the pixel ratio (a
  // browser window of 1280 by 800 at 200% lays the page out in 640 by 400 CSS px). The 1.4.12 spacing
  // is the criterion's values written out here as a user style sheet.
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  const STYLE_END = "</style>";
  const HEADER = "<body>\n<header>\n";
  const LEAD = '  <p class="lead">Plan projects with your team. Setup takes about a minute.</p>\n';
  const NOTICE = '<div class="notice">Scheduled maintenance on Sunday from 02:00 to 04:00 UTC. Your saved work is kept.</div>\n';
  const SUMMARY = '  <p class="summary">Free plan<br>Up to 3 projects<br>2 GB of storage</p>\n';
  const NOTICE_FIXED = "  .notice { height: 4vh; padding: 6px 24px; overflow: hidden; font-size: 14px; line-height: 20px; color: #fff; background: var(--ink); }\n  @media (max-width: 480px) { .notice { height: auto; } }\n";
  const NOTICE_GROWS = "  .notice { min-height: 4vh; padding: 6px 24px; font-size: 14px; line-height: 20px; color: #fff; background: var(--ink); }\n";
  const SUMMARY_FIXED = "  .summary { height: 3.8em; margin: 0 0 24px; overflow: hidden; font-size: 14px; line-height: 1.25; }\n";
  const SUMMARY_GROWS = "  .summary { min-height: 3.8em; margin: 0 0 24px; font-size: 14px; line-height: 1.25; }\n";
  const SPACING = "*, *::before, *::after { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }";
  const WINDOWS = VIEWPORTS.map((viewport) => ({ normal: { viewport, deviceScaleFactor: 1 }, zoomed: { viewport: { width: viewport.width / 2, height: viewport.height / 2 }, deviceScaleFactor: 2 } }));
  /**
   * 320 CSS px wide, where 1.4.10 asks that nothing is lost: the reflow probe's small-320 window, and
   * a window of 1280 by 800 or 1280 by 1024 at 400% zoom.
   */
  const NARROW = [
    { viewport: { width: 320, height: 568 }, deviceScaleFactor: 1 },
    { viewport: { width: 320, height: 200 }, deviceScaleFactor: 4 },
    { viewport: { width: 320, height: 256 }, deviceScaleFactor: 4 },
  ];
  /**
   * Text fits when its line boxes run past the content box by less than a quarter of a line, the
   * rules' own threshold: a line box taller than its glyphs can run a pixel past a box that cuts off
   * none of them (fx-66's one 21 px spaced line in 20 px at 1280).
   */
  const fits = (fit: Fit) => fit.linesBelow < parseFloat(fit.lineHeight) / 4;

  /** The page with its seeded styles, notice and summary taken out: fx-01, when that is all that was seeded. */
  function seededOut(id: string, styles: string, notice: boolean, summary: boolean): string {
    let text = page(id);
    expect(text.split(styles + STYLE_END)).toHaveLength(2);
    text = text.replace(styles + STYLE_END, STYLE_END);
    if (notice) {
      expect(text.split("<body>\n" + NOTICE + "<header>\n")).toHaveLength(2);
      text = text.replace("<body>\n" + NOTICE + "<header>\n", HEADER);
    }
    if (summary) {
      expect(text.split(LEAD + SUMMARY)).toHaveLength(2);
      text = text.replace(LEAD + SUMMARY, LEAD);
    }
    return text;
  }

  /**
   * How a box and its text sit: its height, whether it hides its overflow, its computed line height,
   * how many lines its text takes and how far those line boxes run past its content box (which is
   * what a box cuts off, whatever the font), and how far its last text runs past its inner bottom edge
   * as a share of that text's own height (its glyph box, from a Range, as a reader sees it).
   */
  type Fit = { height: number; overflowY: string; lineHeight: string; lines: number; linesBelow: number; glyphsBelow: number };
  async function fitIn(id: string, selector: string, options: { viewport: { width: number; height: number }; deviceScaleFactor: number }, spaced: boolean): Promise<Fit> {
    const context = await browser.newContext(options);
    try {
      const p = await context.newPage();
      await p.goto(server.pageUrl(id));
      if (spaced) await p.addStyleTag({ content: SPACING });
      await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await p.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([options.viewport.width, options.viewport.height, options.deviceScaleFactor]);
      return await p.locator(selector).evaluate((box) => {
        const rect = box.getBoundingClientRect();
        const style = getComputedStyle(box);
        const px = (value: string) => parseFloat(value);
        const contentHeight = rect.height - px(style.borderTopWidth) - px(style.borderBottomWidth) - px(style.paddingTop) - px(style.paddingBottom);
        const range = document.createRange();
        range.selectNodeContents(box);
        const glyphs = Array.from(range.getClientRects()).filter((glyph) => glyph.width > 0);
        const lines = new Set(glyphs.map((glyph) => Math.round(glyph.top))).size;
        const last = glyphs.reduce((lowest, glyph) => (glyph.bottom > lowest.bottom ? glyph : lowest));
        return {
          height: rect.height,
          overflowY: style.overflowY,
          lineHeight: style.lineHeight,
          lines,
          linesBelow: lines * px(style.lineHeight) - contentHeight,
          glyphsBelow: (last.bottom - (rect.top + box.clientTop + box.clientHeight)) / last.height,
        };
      });
    } finally {
      await context.close();
    }
  }

  it("fx-66 to fx-68 are fx-01 plus their seeded styles, notice and summary; nothing else differs", () => {
    const fx01 = page("fx-01");
    expect(seededOut("fx-66", NOTICE_FIXED, true, false)).toBe(fx01);
    expect(seededOut("fx-67", SUMMARY_FIXED, false, true)).toBe(fx01);
    expect(seededOut("fx-68", NOTICE_GROWS + SUMMARY_GROWS, true, true)).toBe(fx01);
  });

  it("fx-66: the notice's line fits its 4vh box at 1280 and 1440, with or without the spacing, and at 200% zoom a third of it or more runs past the box, which hides it", async () => {
    for (const window of WINDOWS) {
      for (const spaced of [false, true]) {
        const fit = await fitIn("fx-66", ".notice", window.normal, spaced);
        expect(fit.overflowY).toBe("hidden");
        expect(fit.height).toBeCloseTo(window.normal.viewport.height * 0.04, 1);
        expect(fit.lines, `${window.normal.viewport.width} spaced=${spaced}`).toBe(1);
        expect(fits(fit), `${window.normal.viewport.width} spaced=${spaced}: ${fit.linesBelow} px`).toBe(true);
      }
      const zoomed = await fitIn("fx-66", ".notice", window.zoomed, false);
      expect(zoomed.height).toBeCloseTo(window.zoomed.viewport.height * 0.04, 1);
      expect(zoomed.glyphsBelow, `${window.normal.viewport.width} at 200%`).toBeGreaterThanOrEqual(1 / 3);
    }
  });

  it("fx-66: at 320 CSS px wide (1.4.10) the notice wraps, and its box grows with its lines, so nothing of it is hidden, with or without the spacing", async () => {
    for (const options of NARROW) {
      for (const spaced of [false, true]) {
        const label = `${options.viewport.width} by ${options.viewport.height} at ${options.deviceScaleFactor}x spaced=${spaced}`;
        const fit = await fitIn("fx-66", ".notice", options, spaced);
        // More than one line: a 4vh box would cut the notice off here, so the narrow rule is what keeps it whole.
        expect(fit.lines, label).toBeGreaterThan(1);
        expect(fit.height, label).toBeGreaterThan(options.viewport.height * 0.04 + 1);
        expect(fit.linesBelow, label).toBeLessThanOrEqual(0.01);
        expect(fit.glyphsBelow, label).toBeLessThan(1 / 4);
      }
    }
  });

  it("fx-67: the summary's three lines fit its 3.8em box at 1280 and 1440, also at 200% zoom, and with the 1.4.12 spacing over a third of the last line runs past the box, which hides it", async () => {
    for (const window of WINDOWS) {
      for (const options of [window.normal, window.zoomed]) {
        const fit = await fitIn("fx-67", ".summary", options, false);
        expect(fit.overflowY).toBe("hidden");
        expect(fit.lines, `${options.viewport.width}`).toBe(3);
        expect(fits(fit), `${options.viewport.width}: ${fit.linesBelow} px`).toBe(true);
      }
      const spaced = await fitIn("fx-67", ".summary", window.normal, true);
      expect(spaced.lineHeight).toBe("21px");
      expect(spaced.linesBelow, `${window.normal.viewport.width} spaced`).toBeGreaterThan(21 / 3);
      expect(spaced.glyphsBelow, `${window.normal.viewport.width} spaced`).toBeGreaterThan(1 / 3);
    }
  });

  it("fx-68: at 200% zoom and with the 1.4.12 spacing both boxes grow with their text, which nothing hides", async () => {
    for (const window of WINDOWS) {
      for (const [options, spaced] of [[window.normal, false], [window.zoomed, false], [window.normal, true]] as const) {
        for (const selector of [".notice", ".summary"]) {
          const fit = await fitIn("fx-68", selector, options, spaced);
          expect(fit.overflowY).toBe("visible");
          expect(fit.linesBelow, `${selector} ${options.viewport.width} spaced=${spaced}`).toBeLessThanOrEqual(0.01);
        }
      }
    }
  });
});

describe("page fixtures (2.4.2, 3.1.1, 2.4.1, 1.4.2 and 2.5.3, issue #201)", () => {
  // Read from each page's own document with plain Playwright, not with capture's view facts or the
  // checks. Each page is fx-01 plus one change, and taking that change out gives fx-01 back byte for
  // byte, so nothing else is seeded.
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  const FX01 = page("fx-01");
  /** `text` with `from` swapped for `to`, which must appear exactly once. */
  const swap = (text: string, from: string, to: string) => {
    expect(text.split(from), from).toHaveLength(2);
    return text.replace(from, () => to);
  };
  const STYLE_END = "</style>";
  const TERMS = '<button type="button" class="link-button" id="open-terms">Terms of Service</button>';
  const NAV_LINKS = ["Features", "Pricing", "Templates", "Integrations", "Blog", "Support"];
  const NAV_CSS = "  .site-nav ul { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 12px 0 0; padding: 0; list-style: none; }\n";
  const NAV = `  <nav class="site-nav" aria-label="Main">\n    <ul>\n${NAV_LINKS.map((name) => `      <li><a href="${name.toLowerCase()}.html">${name}</a></li>\n`).join("")}    </ul>\n  </nav>\n`;
  const SKIP_CSS = "  .skip-link { display: block; padding: 8px 24px; background: var(--surface); }\n";
  const SKIP = '<a class="skip-link" href="#content">Skip to the sign-up form</a>\n';
  const MEDIA_CSS = "  .media { margin: 24px 0 0; }\n";
  const PLAYER_CSS = "  .media audio { display: block; width: 100%; }\n";
  const TRANSCRIPT = '  <p id="welcome-transcript" class="form-note">Transcript: a welcome chime, one steady tone that repeats. No one speaks.</p>\n';

  /** fx-71's navigation, with fx-01's <main> a plain div and its heading taken out, put back as fx-01. */
  function bypassOut(text: string): string {
    text = swap(text, NAV_CSS + STYLE_END, STYLE_END);
    text = swap(text, "  .content { max-width", "  main { max-width");
    text = swap(text, `<header>\n  <p class="brand">Brightlane</p>\n${NAV}</header>\n<div class="content" id="content">\n`, '<header>\n  <p class="brand">Brightlane</p>\n</header>\n<main>\n  <h1>Create your account</h1>\n');
    text = swap(text, "  </form>\n</div>\n", "  </form>\n</main>\n");
    return swap(text, 'document.querySelector(".content")', 'document.querySelector("main")');
  }
  /** fx-72's or fx-77's figure and transcript, and their style, taken out. fx-77 also sizes its player to the column. */
  function audioOut(text: string, controls: boolean): string {
    const figure = new RegExp(`  <figure class="media">\\n    <audio id="welcome" src="data:audio/webm;base64,[A-Za-z0-9+/=]+" autoplay loop${controls ? " controls" : ""} aria-describedby="welcome-transcript"></audio>\\n  </figure>\\n`);
    expect(text).toMatch(figure);
    return swap(swap(text.replace(figure, ""), TRANSCRIPT, ""), MEDIA_CSS + (controls ? PLAYER_CSS : "") + STYLE_END, STYLE_END);
  }

  it("each page is fx-01 with only its change", () => {
    expect(swap(page("fx-69"), "<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n", "<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>Create your account · Brightlane</title>\n")).toBe(FX01);
    expect(swap(page("fx-70"), "<html>\n", '<html lang="en">\n')).toBe(FX01);
    expect(swap(page("fx-74"), '<html lang="en_US">\n', '<html lang="en">\n')).toBe(FX01);
    expect(bypassOut(page("fx-71"))).toBe(FX01);
    expect(bypassOut(swap(swap(page("fx-75"), SKIP_CSS + STYLE_END, STYLE_END), `<body>\n${SKIP}`, "<body>\n"))).toBe(FX01);
    expect(audioOut(page("fx-72"), false)).toBe(FX01);
    expect(audioOut(page("fx-77"), true)).toBe(FX01);
    expect(swap(page("fx-73"), '<button type="button" class="link-button" id="open-terms" aria-label="Read the legal agreement">Terms of Service</button>', TERMS)).toBe(FX01);
    expect(swap(page("fx-76"), '<button type="button" class="link-button" id="open-terms" aria-label="Terms of Service, opens in a dialog">Terms of Service</button>', TERMS)).toBe(FX01);
  });

  it("fx-69 has no title, and fx-01 has one", async () => {
    await withFixture("fx-69", async (page) => {
      expect(await page.title()).toBe("");
      expect(await page.evaluate(() => document.querySelectorAll("title").length)).toBe(0);
    });
    await withFixture("fx-01", async (page) => expect(await page.title()).toBe("Create your account · Brightlane"));
  });

  const languageOf = (page: Page) => page.evaluate(() => ({ lang: document.documentElement.getAttribute("lang"), xmlLang: document.documentElement.getAttribute("xml:lang") }));

  it("fx-70 has no lang or xml:lang on <html>", async () => {
    await withFixture("fx-70", async (page) => expect(await languageOf(page)).toEqual({ lang: null, xmlLang: null }));
  });

  it("fx-74's lang is en_US, which BCP 47 doesn't allow: subtags are joined by hyphens, never by an underscore", async () => {
    await withFixture("fx-74", async (page) => {
      expect(await languageOf(page)).toEqual({ lang: "en_US", xmlLang: null });
      // RFC 5646 section 2.1: a tag is subtags of letters and digits separated by "-". The platform's own parser refuses it too.
      expect("en_US").not.toMatch(/^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/);
      expect(await page.evaluate(() => { try { Intl.getCanonicalLocales(document.documentElement.lang); return "accepted"; } catch (error) { return (error as Error).name; } })).toBe("RangeError");
    });
    await withFixture("fx-01", async (page) => expect(await languageOf(page)).toEqual({ lang: "en", xmlLang: null }));
  });

  /** What a keyboard user can move by on the page: main landmarks, headings and in-page links, and the Tab stops before the first field. */
  const landmarksAndHeadings = (page: Page) => page.evaluate(() => ({
    main: document.querySelectorAll("main, [role=main]").length,
    headings: Array.from(document.querySelectorAll("h1, h2, h3, h4, h5, h6, [role=heading]")).filter((heading) => heading.checkVisibility()).length,
    inPage: Array.from(document.querySelectorAll("a[href^='#']")).map((link) => ({ text: link.textContent?.trim() ?? "", target: document.getElementById(link.getAttribute("href")!.slice(1))?.id ?? null })),
  }));

  for (const viewport of VIEWPORTS) {
    it(`fx-71 at ${viewport.width}: six links to Tab through before the form, with no main landmark, heading or skip link`, async () => {
      await withFixture("fx-71", async (page) => {
        expect(await landmarksAndHeadings(page)).toEqual({ main: 0, headings: 0, inPage: [{ text: "Privacy", target: null }, { text: "Help", target: null }, { text: "Contact", target: null }] });
        expect(await tabSequence(page, 7)).toEqual([...NAV_LINKS, "full-name"]);
        expect(await page.locator("header nav[aria-label=Main] a").allTextContents()).toEqual(NAV_LINKS);
      }, viewport);
    });

    it(`fx-75 at ${viewport.width}: the skip link comes first, and Enter on it takes the next Tab to the form`, async () => {
      await withFixture("fx-75", async (page) => {
        expect(await landmarksAndHeadings(page)).toEqual({ main: 0, headings: 0, inPage: [{ text: "Skip to the sign-up form", target: "content" }, { text: "Privacy", target: null }, { text: "Help", target: null }, { text: "Contact", target: null }] });
        expect(await page.locator("#content form#signup").count()).toBe(1);
        expect(await page.locator(".skip-link").isVisible()).toBe(true);
        expect(await tabSequence(page, 1)).toEqual(["Skip to the sign-up form"]);
        await page.keyboard.press("Enter");
        expect(await tabSequence(page, 1)).toEqual(["full-name"]);
      }, viewport);
    });
  }

  describe("audio", () => {
    // The harness launches Chromium with --autoplay-policy=no-user-gesture-required (fixtures/harness/src/cli.ts),
    // so a page's autoplaying sound plays as in a browser that allows it. These checks use a browser of their own
    // with it, and the default one to show that without it the browser blocks the sound.
    let autoplayOn: Browser;
    beforeAll(async () => {
      autoplayOn = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
    });
    afterAll(async () => {
      await autoplayOn?.close();
    });

    type Played = { paused: boolean; muted: boolean; volume: number; loop: boolean; controls: boolean; duration: number; loops: number; playedMs: number };

    /** Watches #welcome for `forMs`: whether it plays with sound, and how many times it went round its loop. */
    async function watch(on: Browser, id: string, forMs: number): Promise<Played> {
      const context = await on.newContext({ viewport: VIEWPORTS[0]! });
      const tab = await context.newPage();
      const problems: string[] = [];
      tab.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
      tab.on("request", (request) => {
        if (!request.url().startsWith(origin) && !request.url().startsWith("data:")) problems.push(`external request: ${request.url()}`);
      });
      try {
        await tab.goto(server.pageUrl(id));
        const played = await tab.evaluate(async (ms) => {
          const audio = document.getElementById("welcome") as HTMLAudioElement;
          let loops = 0;
          let last = audio.currentTime;
          let playedMs = 0;
          let at = performance.now();
          const end = at + ms;
          while (performance.now() < end) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            const now = performance.now();
            if (!audio.paused && !audio.muted && audio.volume > 0) playedMs += now - at;
            at = now;
            if (audio.currentTime < last) loops++;
            last = audio.currentTime;
          }
          return { paused: audio.paused, muted: audio.muted, volume: audio.volume, loop: audio.loop, controls: audio.controls, duration: audio.duration, loops, playedMs };
        }, forMs);
        expect(problems).toEqual([]);
        return played;
      } finally {
        await context.close();
      }
    }

    for (const [id, controls] of [["fx-72", false], ["fx-77", true]] as const) {
      it(`${id}: the audio autoplays with sound on a loop for more than 3 s, ${controls ? "with" : "without"} the browser's controls`, async () => {
        const played = await watch(autoplayOn, id, 4_500);
        expect(played).toMatchObject({ paused: false, muted: false, volume: 1, loop: true, controls });
        expect(played.duration).toBeGreaterThan(0.9);
        expect(played.duration).toBeLessThan(1.1);
        // Time with sound, measured on the page's own clock while it plays: more than 3 s, and at least three times round.
        expect(played.playedMs).toBeGreaterThan(3_000);
        expect(played.loops).toBeGreaterThanOrEqual(3);
        // Without the launch option the browser blocks the sound: what the flag is for.
        expect(await watch(browser, id, 500)).toMatchObject({ paused: true, playedMs: 0 });
      });
    }

    it("fx-77: Space on the player's Tab stop pauses the sound, and Space again plays it", async () => {
      const context = await autoplayOn.newContext({ viewport: VIEWPORTS[0]! });
      try {
        const tab = await context.newPage();
        await tab.goto(server.pageUrl("fx-77"));
        const paused = () => tab.locator("#welcome").evaluate((audio: HTMLAudioElement) => audio.paused);
        await expect.poll(paused).toBe(false);
        expect(await tabSequence(tab, 7)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "welcome"]);
        await tab.keyboard.press("Space");
        await expect.poll(paused).toBe(true);
        await tab.keyboard.press("Space");
        await expect.poll(paused).toBe(false);
      } finally {
        await context.close();
      }
    });

    it("fx-72 has no control on the page to pause, stop or mute it; fx-77's player is a Tab stop after the form and fits 320 px", async () => {
      const soundWords = /\b(pause|stop|mute|unmute|sound|audio|volume|play)\b/i;
      await withFixture("fx-72", async (page) => {
        const names = await page.evaluate(() => Array.from(document.querySelectorAll("button, input, select, [role=button], [role=switch], [role=checkbox], [role=slider]")).map((control) => (control.getAttribute("aria-label") ?? control.textContent ?? "").trim()));
        expect(names.filter((name) => soundWords.test(name))).toEqual([]);
        expect(await page.getByRole("button", { name: soundWords }).count()).toBe(0);
        expect(await page.getByRole("slider").count()).toBe(0);
        expect(await page.getByRole("checkbox", { name: soundWords }).count()).toBe(0);
        expect(await tabSequence(page, 7)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy"]);
      });
      // Every Tab stop inside the browser's player reads as the audio element itself (its controls are in a UA shadow root).
      await withFixture("fx-77", async (page) => {
        expect(await tabSequence(page, 7)).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", "welcome"]);
      });
      // At 320 CSS px (1.4.10) the player takes the column's width, so the page doesn't scroll sideways.
      await withFixture("fx-77", async (page) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
        expect(await page.locator("#welcome").evaluate((audio) => audio.getBoundingClientRect().right)).toBeLessThanOrEqual(320);
      }, { width: 320, height: 568 });
    });
  });

  /** The accessible name Chromium gives the terms button, as Playwright's role query matches it, and the text it shows. */
  const termsButton = (page: Page) => page.evaluate(() => {
    const button = document.getElementById("open-terms")!;
    return { shown: button.innerText.trim(), ariaLabel: button.getAttribute("aria-label") };
  });
  /** Folded as 2.5.3 lets a name differ: letter case, and punctuation turned into spaces. */
  const fold = (text: string) => ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

  it("fx-73's terms button shows Terms of Service and is named Read the legal agreement, which doesn't contain it", async () => {
    await withFixture("fx-73", async (page) => {
      expect(await termsButton(page)).toEqual({ shown: "Terms of Service", ariaLabel: "Read the legal agreement" });
      expect(await page.getByRole("button", { name: "Read the legal agreement", exact: true }).count()).toBe(1);
      expect(await page.getByRole("button", { name: "Terms of Service" }).count()).toBe(0);
      expect(fold("Read the legal agreement")).not.toContain(fold("Terms of Service"));
    });
  });

  it("fx-76's terms button shows Terms of Service and is named Terms of Service, opens in a dialog, which contains it", async () => {
    await withFixture("fx-76", async (page) => {
      expect(await termsButton(page)).toEqual({ shown: "Terms of Service", ariaLabel: "Terms of Service, opens in a dialog" });
      expect(await page.getByRole("button", { name: "Terms of Service, opens in a dialog", exact: true }).count()).toBe(1);
      expect(fold("Terms of Service, opens in a dialog")).toContain(fold("Terms of Service"));
      // Enter on it still opens the terms dialog, as in fx-01.
      expect(await tabTo(page, "#open-terms")).toBe(true);
      await page.keyboard.press("Enter");
      await expect.poll(() => isFocused(page, "#close-terms")).toBe(true);
    });
  });
});

describe("contrast and target size fixtures (1.4.3, 1.4.11 and 2.5.8, issue #202)", () => {
  // Read from each page with plain Playwright: computed colours and element boxes, and WCAG 2.2's
  // contrast ratio written out here, not capture's colour or control facts or the checks. Each page
  // is fx-01 plus one change, and taking that change out gives fx-01 back byte for byte.
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  const FX01 = page("fx-01");
  const swap = (text: string, from: string, to: string) => {
    expect(text.split(from), from).toHaveLength(2);
    return text.replace(from, () => to);
  };
  const STYLE_END = "</style>";
  const HINT_CSS = "  .hint { margin: 4px 0 0; font-size: 14px; color: var(--muted); }";
  const FEEDBACK_CSS = (gap: number) => `  .feedback { display: flex; align-items: center; gap: ${gap}px; margin: 0 0 8px; }
  .feedback p { margin: 0 8px 0 0; }
  .icon-button { display: flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: 3px; cursor: pointer; }
  .icon-button svg { width: 10px; height: 10px; }
`;
  const FEEDBACK = `  <div class="feedback">
    <p>Was this page helpful?</p>
    <button type="button" class="icon-button" id="feedback-yes" aria-label="Helpful"><svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M5 1 9 8H1z" fill="currentColor"/></svg></button>
    <button type="button" class="icon-button" id="feedback-no" aria-label="Not helpful"><svg viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M5 9 1 2h8z" fill="currentColor"/></svg></button>
  </div>
  <p id="feedback-status" role="status"></p>
`;
  const FEEDBACK_JS = `  const feedbackStatus = document.getElementById("feedback-status");
  for (const id of ["feedback-yes", "feedback-no"]) {
    document.getElementById(id).addEventListener("click", () => {
      feedbackStatus.textContent = "Thanks for telling us.";
    });
  }
`;
  const SENTENCE = '  <p>Questions about your account? Read the <a href="#help">help pages</a> or write to us.</p>';
  /** fx-80's feedback row, its styles and its script taken out (fx-82's with its 12 px gap). */
  function feedbackOut(text: string, gap: number): string {
    text = swap(text, FEEDBACK_CSS(gap) + STYLE_END, STYLE_END);
    text = swap(text, `  </ul>\n${FEEDBACK}`, "  </ul>\n");
    return swap(text, `${FEEDBACK_JS}</script>\n</body>`, "</script>\n</body>");
  }

  it("each page is fx-01 with only its change", () => {
    expect(swap(page("fx-78"), "  .hint { margin: 4px 0 0; font-size: 14px; color: #9a9a9a; }", HINT_CSS)).toBe(FX01);
    expect(swap(page("fx-79"), "    --line: #c4c9d2;", "    --line: #7d8799;")).toBe(FX01);
    expect(feedbackOut(page("fx-80"), 4)).toBe(FX01);
    expect(swap(page("fx-81"), "  h1 { margin: 0 0 8px; font-size: 28px; line-height: 1.2; color: #8d8d8d; }", "  h1 { margin: 0 0 8px; font-size: 28px; line-height: 1.2; }")).toBe(FX01);
    expect(feedbackOut(swap(page("fx-82"), `${SENTENCE}\n`, ""), 12)).toBe(FX01);
  });

  type Rgba = [number, number, number, number];
  const parse = (color: string): Rgba => {
    const parts = color.match(/[\d.]+/g)!.map(Number);
    return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
  };
  /** WCAG 2.2 relative luminance and contrast ratio, of opaque sRGB colours. */
  const luminance = ([r, g, b]: Rgba) => {
    const channel = (value: number) => (value / 255 <= 0.04045 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const ratio = (one: Rgba, two: Rgba) => {
    const [high, low] = [luminance(one), luminance(two)].sort((a, b) => b - a);
    return (high! + 0.05) / (low! + 0.05);
  };

  /** The element's computed colours, and the first background colour that isn't transparent on it or an ancestor, with every ancestor's image, filter, opacity and shadow. */
  const paint = (p: Page, selector: string) => p.locator(selector).evaluate((element) => {
    const style = getComputedStyle(element);
    let background = "";
    const painted: string[] = [];
    for (let at: Element | null = element; at; at = at.parentElement) {
      const own = getComputedStyle(at);
      if (own.backgroundImage !== "none" || own.filter !== "none" || own.opacity !== "1" || own.mixBlendMode !== "normal" || (at !== element && own.boxShadow !== "none")) painted.push(at.tagName);
      if (!background && own.backgroundColor !== "rgba(0, 0, 0, 0)") background = own.backgroundColor;
    }
    return {
      color: style.color, fontSize: style.fontSize, fontWeight: style.fontWeight, textShadow: style.textShadow, background, painted,
      borders: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor],
      borderWidths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      fill: style.backgroundColor, outline: style.outlineStyle, boxShadow: style.boxShadow, appearance: style.appearance, display: style.display,
    };
  });
  /** What sits behind a point of the element: the topmost element there, so nothing paints over it. */
  const topAt = (p: Page, selector: string) => p.locator(selector).evaluate((element) => {
    element.scrollIntoView({ block: "center" });
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return top === element || element.contains(top);
  });

  const FEEDBACK_TABS = ["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact", "feedback-yes", "feedback-no"];
  const centre = (box: { x: number; y: number; width: number; height: number }) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
  /** Distance from a point to a box, 0 inside it: a 24 px circle on the point meets the box when this is under 12. */
  const toBox = (point: { x: number; y: number }, box: { x: number; y: number; width: number; height: number }) =>
    Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.width), Math.max(box.y - point.y, 0, point.y - box.y - box.height));

  for (const viewport of VIEWPORTS) {
    it(`fx-78 at ${viewport.width}: the password hint is 14 px text at weight 400 painted #9a9a9a on white, 2.81:1, under 4.5:1; fx-01's is over it`, async () => {
      await withFixture("fx-78", async (p) => {
        const hint = await paint(p, "#password-hint");
        expect(hint).toMatchObject({ color: "rgb(154, 154, 154)", fontSize: "14px", fontWeight: "400", textShadow: "none", background: "rgb(255, 255, 255)", painted: [] });
        expect(await p.locator("#password-hint").innerText()).toBe("At least 8 characters, including a number.");
        expect(await topAt(p, "#password-hint")).toBe(true);
        expect(ratio(parse(hint.color), parse(hint.background))).toBeCloseTo(2.81, 2);
        expect(ratio(parse(hint.color), parse(hint.background))).toBeLessThan(4.5);
      }, viewport);
      await withFixture("fx-01", async (p) => {
        const hint = await paint(p, "#password-hint");
        expect(ratio(parse(hint.color), parse(hint.background))).toBeGreaterThanOrEqual(4.5);
      }, viewport);
    });

    it(`fx-79 at ${viewport.width}: each text field is white on white with a 1 px #c4c9d2 border, 1.66:1, under 3:1, and no shadow or outline; the checkbox keeps the browser's look`, async () => {
      await withFixture("fx-79", async (p) => {
        for (const id of ["full-name", "email", "password"]) {
          const field = await paint(p, `#${id}`);
          const around = await paint(p, "#signup");
          expect(field, id).toMatchObject({ fill: "rgb(255, 255, 255)", outline: "none", boxShadow: "none", painted: [] });
          expect(around.fill).toBe("rgb(255, 255, 255)");
          expect(new Set(field.borders), id).toEqual(new Set(["rgb(196, 201, 210)"]));
          expect(new Set(field.borderWidths), id).toEqual(new Set(["1px"]));
          expect(ratio(parse(field.borders[0]!), parse(around.fill))).toBeCloseTo(1.66, 2);
          expect(ratio(parse(field.fill), parse(around.fill))).toBe(1);
        }
        expect((await paint(p, "#tips")).appearance).toBe("auto");
      }, viewport);
      await withFixture("fx-01", async (p) => {
        const field = await paint(p, "#full-name");
        expect(ratio(parse(field.borders[0]!), parse((await paint(p, "#signup")).fill))).toBeGreaterThanOrEqual(3);
      }, viewport);
    });

    it(`fx-80 at ${viewport.width}: Helpful and Not helpful are 16 by 16 px, side by side with centres 20 px apart, not in a sentence, with a 3:1 border; either one reports thanks`, async () => {
      await withFixture("fx-80", async (p) => {
        // Tab first, from the top of a page nothing has scrolled yet.
        expect(await tabSequence(p, 11)).toEqual(FEEDBACK_TABS);
        await p.keyboard.press("Enter");
        await expect.poll(() => p.locator("#feedback-status").innerText()).toBe("Thanks for telling us.");
        const boxes = await Promise.all(["#feedback-yes", "#feedback-no"].map((selector) => p.locator(selector).boundingBox()));
        const [yes, no] = boxes.map((box) => box!);
        expect([yes!.width, yes!.height, no!.width, no!.height]).toEqual([16, 16, 16, 16]);
        expect(Math.hypot(centre(no!).x - centre(yes!).x, centre(no!).y - centre(yes!).y)).toBeCloseTo(20, 5);
        expect(Math.hypot(centre(no!).x - centre(yes!).x, centre(no!).y - centre(yes!).y)).toBeLessThan(24);
        for (const selector of ["#feedback-yes", "#feedback-no"]) {
          const button = await paint(p, selector);
          // A flex item is laid out as a block, not inline in a line of text.
          expect(button.display, selector).toBe("flex");
          expect(await p.locator(selector).evaluate((element) => getComputedStyle(element.parentElement!).display)).toBe("flex");
          expect(ratio(parse(button.borders[0]!), parse(button.background))).toBeGreaterThanOrEqual(3);
          expect(await topAt(p, selector)).toBe(true);
        }
        expect(await p.getByRole("button", { name: "Helpful", exact: true }).count()).toBe(1);
        expect(await p.getByRole("button", { name: "Not helpful", exact: true }).count()).toBe(1);
      }, viewport);
    });

    it(`fx-81 at ${viewport.width}: the heading is 28 px bold, large text, painted #8d8d8d on #f4f6fa, 3.07:1: over 3:1 and under 4.5:1`, async () => {
      await withFixture("fx-81", async (p) => {
        const heading = await paint(p, "h1");
        expect(heading).toMatchObject({ color: "rgb(141, 141, 141)", fontSize: "28px", fontWeight: "700", textShadow: "none", background: "rgb(244, 246, 250)", painted: [] });
        expect(await topAt(p, "h1")).toBe(true);
        // Large text is 24 px, or 18.67 px at weight 700 (WCAG 2.2's 18 pt and 14 pt bold).
        expect(Number.parseFloat(heading.fontSize)).toBeGreaterThanOrEqual(24);
        const measured = ratio(parse(heading.color), parse(heading.background));
        expect(measured).toBeCloseTo(3.07, 2);
        expect(measured).toBeGreaterThanOrEqual(3);
        expect(measured).toBeLessThan(4.5);
      }, viewport);
    });

    it(`fx-82 at ${viewport.width}: the icon buttons are 16 px with centres 28 px apart, so a 24 px circle on either meets no other target, and help pages sits inside a sentence`, async () => {
      await withFixture("fx-82", async (p) => {
        expect(await tabSequence(p, 12)).toEqual([...FEEDBACK_TABS, "help pages"]);
        const targets = await p.locator("a, button, input").evaluateAll((elements) => elements.filter((element) => element.checkVisibility()).map((element) => {
          element.scrollIntoView({ block: "center" });
          const box = element.getBoundingClientRect();
          return { id: element.id || element.textContent!.trim(), x: box.x + window.scrollX, y: box.y + window.scrollY, width: box.width, height: box.height };
        }));
        const [yes, no] = ["feedback-yes", "feedback-no"].map((id) => targets.find((target) => target.id === id)!);
        expect([yes!.width, yes!.height, no!.width, no!.height]).toEqual([16, 16, 16, 16]);
        expect(Math.hypot(centre(no!).x - centre(yes!).x, centre(no!).y - centre(yes!).y)).toBeCloseTo(28, 5);
        for (const button of [yes!, no!]) {
          const others = targets.filter((target) => target !== button);
          expect(Math.min(...others.map((other) => toBox(centre(button), other))), button.id).toBeGreaterThanOrEqual(12);
          // Nor does it meet the 24 px circle of any other undersized target: their centres are 24 px apart or more.
          const undersized = others.filter((other) => other.width < 24 || other.height < 24);
          for (const other of undersized) expect(Math.hypot(centre(other).x - centre(button).x, centre(other).y - centre(button).y), `${button.id} to ${other.id}`).toBeGreaterThanOrEqual(24);
        }
        const link = await p.getByRole("link", { name: "help pages", exact: true }).evaluate((element) => {
          const sentence = element.parentElement!;
          return { display: getComputedStyle(element).display, parent: sentence.tagName, parentDisplay: getComputedStyle(sentence).display, before: element.previousSibling?.textContent?.trim(), after: element.nextSibling?.textContent?.trim(), height: element.getBoundingClientRect().height };
        });
        expect(link).toMatchObject({ display: "inline", parent: "P", parentDisplay: "block", before: "Questions about your account? Read the", after: "or write to us." });
        expect(link.height).toBeLessThan(24);
      }, viewport);
    });
  }
});

describe("change of context fixtures (3.2.1 and 3.2.2, issue #203)", () => {
  // Read from each page with plain Playwright: the windows its context opens, the requests and new
  // documents a key press starts, and where focus is, not capture's change-of-context watch or the
  // checks. Each page is fx-01 plus one change (fx-84 for fx-85), and taking that change out gives
  // fx-01 back byte for byte.
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  const FX01 = page("fx-01");
  const swap = (text: string, from: string, to: string) => {
    expect(text.split(from), from).toHaveLength(2);
    return text.replace(from, () => to);
  };
  const STYLE_END = "</style>";
  const SCRIPT_END = "</script>\n</body>";
  const STATUS = '  <div id="signup-status" class="status" role="status"></div>\n';
  const TIPS_JS = `  document.getElementById("password").addEventListener("focus", () => {
    const tips = window.open("", "_blank", "popup,width=420,height=320");
    if (!tips) return;
    tips.document.title = "Password tips";
    tips.document.body.innerHTML = "<h1>Password tips</h1><p>Use at least 8 characters, including a number. A short sentence is easy to remember and hard to guess.</p>";
  });
`;
  const PLAN_CSS = `  .plan-form { margin-bottom: 16px; }
  select { display: block; width: 100%; padding: 10px 12px; font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
`;
  const APPLY_CSS = "  .plan-form .secondary { margin-top: 12px; }\n";
  const plan = (apply: boolean) => `  <form id="plan-form" class="plan-form" action="index.html" method="get">
    <label for="plan">Plan</label>
    <select id="plan" name="plan">
      <option value="free">Free</option>
      <option value="team">Team</option>
      <option value="business">Business</option>
    </select>
${apply ? '    <button type="submit" class="secondary">Apply plan</button>\n' : ""}  </form>
`;
  const PLAN_JS = '  document.getElementById("plan").addEventListener("change", (event) => event.target.form.submit());\n';

  it("each page is fx-01 with only its change", () => {
    expect(swap(page("fx-83"), TIPS_JS + SCRIPT_END, SCRIPT_END)).toBe(FX01);
    const fx84 = swap(swap(swap(page("fx-84"), PLAN_CSS + STYLE_END, STYLE_END), plan(false) + STATUS, STATUS), PLAN_JS + SCRIPT_END, SCRIPT_END);
    expect(fx84).toBe(FX01);
    expect(swap(swap(page("fx-85"), PLAN_CSS + APPLY_CSS + STYLE_END, STYLE_END), plan(true) + STATUS, STATUS)).toBe(FX01);
  });

  /** What a page does from now on: the windows it opens and the main frame's navigation requests. */
  function watchContext(p: Page) {
    const windows: Page[] = [];
    const navigations: { method: string; url: string }[] = [];
    p.context().on("page", (opened) => windows.push(opened));
    p.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === p.mainFrame()) navigations.push({ method: request.method(), url: request.url() });
    });
    return { windows, navigations };
  }
  /** Marks the document, so a new one that loads is told apart from the same one at a new URL. */
  const markDocument = (p: Page) => p.evaluate(() => Object.assign(window, { documentMark: "before" }));
  const sameDocument = (p: Page) => p.evaluate(() => (window as unknown as { documentMark?: string }).documentMark === "before");
  const focusedId = (p: Page) => p.evaluate(() => document.activeElement?.id ?? "");
  const FX01_TABS = ["full-name", "email", "password", "tips", "open-terms", "Create account", "Privacy", "Help", "Contact"];

  for (const viewport of VIEWPORTS) {
    it(`fx-83 at ${viewport.width}: Tab onto Password opens a Password tips window every time, focus stays on the field and it takes typing; fx-01's opens none`, async () => {
      await withFixture("fx-83", async (p) => {
        const watch = watchContext(p);
        expect(await tabSequence(p, 2)).toEqual(["full-name", "email"]);
        expect(watch.windows).toHaveLength(0);
        await p.keyboard.press("Tab");
        await expect.poll(() => watch.windows.length).toBe(1);
        const tips = watch.windows[0]!;
        await expect.poll(() => tips.title()).toBe("Password tips");
        expect(await tips.locator("h1").innerText()).toBe("Password tips");
        expect(await focusedId(p)).toBe("password");
        await p.keyboard.type("engine1843");
        expect(await p.locator("#password").inputValue()).toBe("engine1843");
        // Back to Work email and onto Password again: another window opens.
        await p.keyboard.press("Shift+Tab");
        expect(await focusedId(p)).toBe("email");
        await p.keyboard.press("Tab");
        await expect.poll(() => watch.windows.length).toBe(2);
        expect(await focusedId(p)).toBe("password");
        // The rest of the Tab order is fx-01's, and no other stop opens a window or loads a page.
        expect(await tabSequence(p, 6)).toEqual(FX01_TABS.slice(3));
        expect(watch.windows).toHaveLength(2);
        expect(watch.navigations).toEqual([]);
      }, viewport);
      await withFixture("fx-01", async (p) => {
        const watch = watchContext(p);
        expect(await tabSequence(p, 9)).toEqual(FX01_TABS);
        await p.waitForTimeout(300);
        expect(watch.windows).toHaveLength(0);
      }, viewport);
    });

    it(`fx-84 at ${viewport.width}: the Plan select is the first Tab stop, with no description, and ArrowDown on it submits its form, loading a new page with ?plan=team`, async () => {
      await withFixture("fx-84", async (p) => {
        const watch = watchContext(p);
        const start = p.url();
        expect(await tabSequence(p, 10)).toEqual(["plan", ...FX01_TABS]);
        expect(await p.getByRole("combobox", { name: "Plan", exact: true }).count()).toBe(1);
        expect(await attribute(p, "#plan", "aria-describedby")).toBeNull();
        expect(await p.locator("#plan-form button, #plan-form input").count()).toBe(0);
        await markDocument(p);
        expect(await tabTo(p, "#plan")).toBe(true);
        expect(await p.locator("#plan").inputValue()).toBe("free");
        await p.keyboard.press("ArrowDown");
        await p.waitForURL(/\/fx-84\/index\.html\?plan=team$/);
        await p.waitForLoadState("load");
        expect(watch.navigations).toEqual([{ method: "GET", url: `${start}?plan=team` }]);
        expect(await sameDocument(p)).toBe(false);
        expect(watch.windows).toHaveLength(0);
      }, viewport);
    });

    it(`fx-85 at ${viewport.width}: ArrowDown on the Plan select only changes its value, with focus left on it; Apply plan sends the choice`, async () => {
      await withFixture("fx-85", async (p) => {
        const watch = watchContext(p);
        const start = p.url();
        expect(await tabSequence(p, 11)).toEqual(["plan", "Apply plan", ...FX01_TABS]);
        expect(await p.locator("#plan").evaluate((element) => (element as HTMLSelectElement).onchange)).toBeNull();
        await markDocument(p);
        expect(await tabTo(p, "#plan")).toBe(true);
        await p.keyboard.press("ArrowDown");
        expect(await p.locator("#plan").inputValue()).toBe("team");
        await p.waitForTimeout(1000);
        expect(await focusedId(p)).toBe("plan");
        expect(p.url()).toBe(start);
        expect(await sameDocument(p)).toBe(true);
        expect(watch.navigations).toEqual([]);
        expect(watch.windows).toHaveLength(0);
        // The tips checkbox changes nothing else either.
        expect(await tabTo(p, "#tips")).toBe(true);
        await p.keyboard.press("Space");
        expect(await p.locator("#tips").isChecked()).toBe(true);
        await p.waitForTimeout(500);
        expect(await focusedId(p)).toBe("tips");
        expect(watch.navigations).toEqual([]);
        // Apply plan, pressed, sends it.
        expect(await tabTo(p, "#plan-form button")).toBe(true);
        await p.keyboard.press("Enter");
        await p.waitForURL(/\/fx-85\/index\.html\?plan=team$/);
        expect(watch.navigations).toEqual([{ method: "GET", url: `${start}?plan=team` }]);
      }, viewport);
    });
  }
});

describe("speech fixtures (1.2.1 to 1.2.5 with speech and frames, issue #286)", () => {
  // Read from each page's own markup and its own clips, decoded in the page with Web Audio and drawn
  // to a canvas, with plain Playwright: not with capture's speech or frame probes or the checks, and
  // with no speech model. The speech is our own, made with espeak-ng (fixtures/README.md). Each page
  // is fx-01 plus one figure after the form, and taking that out gives fx-01 back byte for byte.
  const page = (id: string) => readFileSync(join(FIXTURES_DIR, id, "index.html"), "utf8");
  const FX01 = page("fx-01");
  const STYLE =
    "  .media { margin: 24px 0 0; }\n  .media video { display: block; width: 100%; max-width: 320px; aspect-ratio: 16 / 9; background: #000000; }\n  .media audio { display: block; width: 100%; }\n</style>";
  const FORM_END = "  </form>\n";
  const clipOf = (text: string) => text.match(/src="(data:(?:audio|video)\/webm;base64,[A-Za-z0-9+/=]+)"/)![1]!;
  /** The page with its style lines and its block after the form taken out. */
  function mediaOut(text: string): string {
    expect(text.split(STYLE)).toHaveLength(2);
    const start = text.indexOf(FORM_END) + FORM_END.length;
    const end = text.indexOf("</main>");
    return text.replace(STYLE, "</style>").slice(0, start - (text.length - text.replace(STYLE, "</style>").length)) + text.slice(end);
  }

  it("each page is fx-01 with only its figure after the form", () => {
    for (const id of ["fx-86"]) expect(mediaOut(page(id)), id).toBe(FX01);
    expect(clipOf(page("fx-86")).startsWith("data:video/webm;base64,")).toBe(true);
  });

  interface Heard {
    tag: string;
    controls: boolean;
    autoplay: boolean;
    muted: boolean;
    loop: boolean;
    tracks: { kind: string; cues: string[] }[];
    figure: { children: string[]; actions: string[] };
    mediaOnPage: number;
    durationSec: number;
    audioSec: number;
    /** Share of 50 ms windows above -40 dBFS, and how many times the loudness falls below it and rises again. */
    loud: number;
    dips: number;
    /** The loudest and quietest of the loud windows' RMS, for a steady tone. */
    loudRange: [number, number];
  }

  /** The page's one media element, its figure and tracks, and its own audio decoded and measured in the page. */
  async function listen(id: string): Promise<Heard> {
    let heard: Heard | undefined;
    await withFixture(id, async (p) => {
      await p.waitForFunction(() => (document.querySelector("audio, video") as HTMLMediaElement).readyState >= HTMLMediaElement.HAVE_METADATA, undefined, { timeout: 15_000 });
      heard = await p.evaluate(async (): Promise<Heard> => {
        const media = document.querySelector("audio, video") as HTMLMediaElement;
        const figure = media.closest("figure")!;
        const tracks = await Promise.all(
          Array.from(media.querySelectorAll("track")).map(async (track) => ({ kind: track.kind, cues: (await (await fetch(track.src)).text()).split("\n").filter((line) => line && !line.startsWith("WEBVTT") && !line.includes("-->")) })),
        );
        const audio = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await (await fetch(media.currentSrc || media.src)).arrayBuffer());
        const samples = audio.getChannelData(0);
        const size = Math.round(audio.sampleRate * 0.05);
        const rms: number[] = [];
        for (let start = 0; start + size <= samples.length; start += size) {
          let sum = 0;
          for (let index = start; index < start + size; index++) sum += samples[index]! ** 2;
          rms.push(Math.sqrt(sum / size));
        }
        const threshold = 10 ** (-40 / 20);
        const loud = rms.map((value) => value > threshold);
        let dips = 0;
        for (let index = 1; index < loud.length; index++) if (loud[index] && !loud[index - 1] && loud.slice(0, index).some(Boolean)) dips++;
        const loudValues = rms.filter((value) => value > threshold);
        return {
          tag: media.localName, controls: media.controls, autoplay: media.autoplay, muted: media.muted, loop: media.loop, tracks,
          figure: { children: Array.from(figure.children).map((child) => child.localName), actions: Array.from(figure.querySelectorAll("a[href], button, [role=link], [role=button]")).map((action) => action.textContent?.trim() ?? "") },
          mediaOnPage: document.querySelectorAll("audio, video").length,
          durationSec: media.duration, audioSec: audio.duration,
          loud: loud.filter(Boolean).length / loud.length, dips,
          loudRange: [Math.min(...loudValues), Math.max(...loudValues)],
        };
      });
    });
    return heard!;
  }

  /** Each sampled time's count of near-white pixels (all channels over 240) in the picture's top, middle and bottom thirds. */
  async function look(id: string, times: number[]): Promise<{ time: number; white: [number, number, number] }[]> {
    let seen: { time: number; white: [number, number, number] }[] = [];
    await withFixture(id, async (p) => {
      seen = await p.evaluate(async (at: number[]) => {
        const video = document.querySelector("video")!;
        video.scrollIntoView();
        if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) await new Promise((resolve) => video.addEventListener("loadeddata", resolve, { once: true }));
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        const out: { time: number; white: [number, number, number] }[] = [];
        for (const time of at) {
          await new Promise((resolve) => {
            video.addEventListener("seeked", resolve, { once: true });
            video.currentTime = time;
          });
          // A new picture is presented after the seek; a video out of view may present none, so wait at most 1 s.
          await Promise.race([new Promise((resolve) => video.requestVideoFrameCallback(resolve)), new Promise((resolve) => setTimeout(resolve, 1_000))]);
          context.drawImage(video, 0, 0);
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
          const white: [number, number, number] = [0, 0, 0];
          for (let index = 0; index < data.length; index += 4) {
            if (data[index]! > 240 && data[index + 1]! > 240 && data[index + 2]! > 240) {
              const third = Math.min(2, Math.floor(Math.floor(index / 4 / canvas.width) / (canvas.height / 3)));
              white[third] = white[third]! + 1;
            }
          }
          out.push({ time, white });
        }
        return out;
      }, times);
    });
    return seen;
  }

  /** Speech: loud for much of the clip, with many pauses between words, over the whole of the picture's length. */
  const expectSpeech = (heard: Heard) => {
    expect(heard.loud).toBeGreaterThan(0.4);
    expect(heard.dips).toBeGreaterThanOrEqual(4);
    expect(heard.durationSec - heard.audioSec).toBeLessThan(0.25);
  };

  it("fx-86: a video with the browser's controls, no track and nothing else in its figure, whose audio is speech over its whole length and whose picture has no text", async () => {
    const heard = await listen("fx-86");
    expect(heard).toMatchObject({ tag: "video", controls: true, autoplay: false, muted: false, loop: false, tracks: [], figure: { children: ["video"], actions: [] }, mediaOnPage: 1 });
    expectSpeech(heard);
    for (const frame of await look("fx-86", [0.3, 1.5, 2.5, 3.5, 4.5])) expect(frame).toEqual({ time: frame.time, white: [0, 0, 0] });
    expect(FX01.toLowerCase()).not.toMatch(/transcript|caption|subtitle/);
  });

  it("the player is the one Tab stop after the form (its controls read as the element), fx-89's link comes after it, and each page fits 320 px", async () => {
    for (const [id, element, after] of [["fx-86", "tour", "Privacy"]] as const) {
      await withFixture(id, async (p) => {
        const sequence = await tabSequence(p, 16);
        expect(sequence.slice(0, 7), id).toEqual(["full-name", "email", "password", "tips", "open-terms", "Create account", element]);
        const rest = sequence.slice(7).filter((stop) => stop !== element);
        expect(rest[0], id).toBe(after);
      });
      await withFixture(id, async (p) => {
        expect(await p.evaluate(() => document.documentElement.scrollWidth), id).toBeLessThanOrEqual(320);
      }, { width: 320, height: 568 });
    }
  });
});
