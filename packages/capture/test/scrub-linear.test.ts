// Card #281: every scrub pattern takes linear time on long runs, and masks exactly what the old patterns masked.
import { describe, expect, it } from "vitest";
import { scrubText } from "../src/index.ts";

// The patterns before #281, the reference for what is masked. They are quadratic on long runs.
const OLD_EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const OLD_CODE = /(?<![\d.,-])\d{6,8}(?![\d,-]|\.\d)/g;
const OLD_JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const OLD_OPAQUE = /\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g;
const oldScrub = (text: string) =>
  text.replace(OLD_JWT, "[token]").replace(OLD_OPAQUE, "[token]").replace(OLD_EMAIL, "[email]").replace(OLD_CODE, "[code]");

const SIZE = 128 * 1024;
const fill = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
// Runs of each pattern's characters with no match in them: letters, digits, both, and separators with no digit.
const LONG_SHAPES: Record<string, string> = {
  letters: fill("x"),
  digits: fill("1"),
  "letters and digits": fill("a1"),
  "letter, dash": fill("a-"),
  "letter, underscore": fill("a_"),
  "letter, dot": fill("a."),
  "digit, dot": fill("1."),
  "digit, comma": fill("1,"),
  "digit, dash": fill("1-"),
  "mixed separators": fill("ab-cd_ef."),
  "letter, plus": fill("a+"),
  dashes: fill("-"),
  underscores: fill("_"),
  dots: fill("."),
  "eyJ, dash": fill("eyJ-"),
  "eyJ, dot": fill("eyJa."),
  "at, letter": fill("a@"),
  "at then letters": `a@${fill("b")}`,
  "at then letter, dot": `a@${fill("b.")}`,
  "seven digits, space": fill("1234567 "),
};

function timed(text: string): { out: string; ms: number } {
  const start = performance.now();
  const out = scrubText(text);
  return { out, ms: performance.now() - start };
}

describe("scrubText on long runs (#281)", () => {
  it("scrubs 128 KB of letters in well under a second, and still masks an email at its end", () => {
    const letters = fill("x");
    const plain = timed(letters);
    expect(plain.out).toBe(letters);
    expect(plain.ms).toBeLessThan(250);
    const withEmail = timed(`${letters} ada@example.com`);
    expect(withEmail.out).toBe(`${letters} [email]`);
    expect(withEmail.ms).toBeLessThan(250);
    // The address glued to the run: the whole run is its local part, as before.
    expect(timed(`${letters}@example.com`).out).toBe("[email]");
  });

  it.each(Object.entries(LONG_SHAPES))("scrubs 128 KB of %s in well under a second", (_shape, text) => {
    expect(timed(text).ms).toBeLessThan(250);
  });

  it("masks long runs as the old patterns did, where they are short enough to compare", () => {
    for (const [shape, text] of Object.entries(LONG_SHAPES)) {
      const sample = text.slice(0, 2000);
      expect(scrubText(sample), shape).toBe(oldScrub(sample));
    }
  });
});

describe("scrubText masks what the old patterns masked (#281)", () => {
  it("gives the old result on the card's samples and on addresses that end inside a run", () => {
    const samples = [
      "write ada@example.com now",
      "a.b+c@mail.example.org,x@y.io",
      "xx@@y.com",
      "@@ a@b.c",
      "name@domain",
      "foo%bar@x.co.uk;z",
      // An address ends after its last letters, and the next one can start right there.
      "a@b.co_x@y.io",
      "a@b.co1x@y.io",
      "a@b.com-x@y.io",
      "a@b.co.x@y.io",
      `${"1".repeat(12)}-${"a".repeat(40)}`,
      `-${"a".repeat(31)}1- --${"a1".repeat(20)}--x`,
      "eyJa.b.c eyJ-eyJa.b.c x-eyJa.b eyJ.a.b.c",
    ];
    for (const text of samples) expect(scrubText(text), text).toBe(oldScrub(text));
  });

  it("gives the old result on random text made of the patterns' pieces", () => {
    // A fixed seed, so a failure names a text that fails every time.
    let seed = 281;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    // Each text joins pieces of one set: single characters, and parts of addresses, tokens and codes.
    const pieceSets = [
      ["a", "Z", "1", ".", "_", "%", "+", "-", "@", " ", ",", "ab@cd.ef", ".io", "@x.co"],
      ["a", "b", "1", ".", "_", "-", "@", "ab@cd.ef", "x@y.io"],
      ["eyJ", "eyJa", "a", "1", "-", "_", ".", " ", "eyJa.b.c"],
      ["a", "1", "-", "_", " ", ".", "a1b2c3d4", "--", "abcdefghij"],
      ["1", "2", "3", ".", ",", "-", " ", "1234567", "a"],
    ];
    const found = { email: 0, token: 0, code: 0 };
    for (let i = 0; i < 6000; i += 1) {
      const pieces = pieceSets[i % pieceSets.length]!;
      const count = 1 + Math.floor(random() * 40);
      let text = "";
      for (let j = 0; j < count; j += 1) text += pieces[Math.floor(random() * pieces.length)];
      const expected = oldScrub(text);
      expect(scrubText(text), JSON.stringify(text)).toBe(expected);
      for (const kind of ["email", "token", "code"] as const) if (expected.includes(`[${kind}]`)) found[kind] += 1;
    }
    // The texts hold many of each kind of match, so a pattern that masks less or more shows up here.
    expect(Math.min(found.email, found.token, found.code)).toBeGreaterThan(200);
  });
});
