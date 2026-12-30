// Trusted input only (CLAUDE.md, non-negotiables): the executor sends no input of its own, and
// capture's builders send it only through page.keyboard and page.mouse. Neither may dispatch
// synthetic events, call element.click() or element.focus(), or fill fields through Playwright's
// locator helpers. Capture's page functions only read; the few allowed ones are listed here.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// Built from parts so this file doesn't match its own patterns if it is ever scanned.
const SYNTHETIC: [string, RegExp][] = [
  ["dispatchEvent", new RegExp(["dispatch", "Event\\("].join(""))],
  ["element.click()", new RegExp(["(?<!mouse)\\.cli", "ck\\("].join(""))],
  ["element.focus()", new RegExp(["\\.foc", "us\\("].join(""))],
  ["new Event", new RegExp(["new (Keyboard|Mouse|Pointer|Input|Focus)?Ev", "ent\\("].join(""))],
];

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => join(entry.parentPath, entry.name));
}

/**
 * `.press(`, `.type(` and friends are allowed only on page.keyboard. A `.type()` with no argument
 * types nothing: it is a read, such as a browser dialog's type (decision #103).
 */
function lockedLocatorCalls(text: string): string[] {
  return [...text.matchAll(/([\w.]+)\.(fill|press|type(?!\(\))|check|setInputFiles)\(/g)].map((match) => match[1]!).filter((receiver) => !/(^|\.)keyboard$/.test(receiver));
}

describe("trusted input", () => {
  for (const file of [...sources("packages/executor/src"), ...sources("packages/capture/src")]) {
    const name = file.slice(ROOT.length);
    it(`${name} sends no synthetic input`, () => {
      const text = readFileSync(file, "utf8");
      for (const [what, pattern] of SYNTHETIC.slice(0, 3)) expect(pattern.test(text), `${name} uses ${what}`).toBe(false);
      expect(SYNTHETIC[3]![1].test(text), `${name} constructs a DOM event`).toBe(false);
      expect(lockedLocatorCalls(text), `${name} sends input outside page.keyboard`).toEqual([]);
    });
  }

  it("the executor itself evaluates no page code: page reads go through capture", () => {
    for (const file of sources("packages/executor/src")) {
      expect(/\.evaluate(Handle)?\(|addInitScript|\.mouse\./.test(readFileSync(file, "utf8")), file).toBe(false);
    }
  });
});
