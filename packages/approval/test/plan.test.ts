// plan, without a browser: which URLs it opens, that it never writes into a folder that exists, and
// what a proposal holds.

import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "playwright";
import { describe, expect, it, vi } from "vitest";
import { checkLoopbackUrl, planView, proposalFor } from "../src/plan.ts";
import { NOT_A_FORM_VIEW, PATTERNS, RULES, SIGN_UP_VIEW, tempDir } from "./helpers.ts";

/** A browser that records whether it was used. */
function unusedBrowser() {
  const newContext = vi.fn();
  return { browser: { newContext } as unknown as Browser, newContext };
}

describe("checkLoopbackUrl", () => {
  it.each(["http://127.0.0.1:4173/fx-01/index.html", "http://localhost/", "https://127.10.0.3:8443/a?b=c", "http://[::1]:3000/"])("opens %s", (url) => {
    expect(checkLoopbackUrl(url).ok).toBe(true);
  });

  it.each([
    ["https://example.com/signup", /isn't a loopback host/],
    ["http://127.0.0.1.example.com/", /isn't a loopback host/],
    ["http://10.0.0.1/", /isn't a loopback host/],
    ["http://0.0.0.0/", /isn't a loopback host/],
    ["file:///etc/passwd", /only http and https/],
    ["http://user:pass@127.0.0.1/", /user name or password/],
    ["not a url", /isn't a URL/],
  ])("refuses %s", (url, reason) => {
    const checked = checkLoopbackUrl(url);
    expect(checked.ok).toBe(false);
    expect(!checked.ok && checked.reason).toMatch(reason);
  });
});

describe("planView", () => {
  it("refuses a URL that isn't loopback before opening anything", async () => {
    const { browser, newContext } = unusedBrowser();
    const out = join(tempDir(), "run");
    const result = await planView({ url: "https://example.com/signup", out, patterns: PATTERNS, rules: RULES, browser });
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/^refusing https:\/\/example\.com\/signup: example\.com isn't a loopback host/) });
    expect(newContext).not.toHaveBeenCalled();
    expect(readdirSync(join(out, ".."))).toEqual([]);
  });

  it("refuses a folder that already exists, even an empty one, before opening anything", async () => {
    const { browser, newContext } = unusedBrowser();
    const out = join(tempDir(), "run");
    mkdirSync(out);
    const result = await planView({ url: "http://127.0.0.1:4100/", out, patterns: PATTERNS, rules: RULES, browser });
    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/already exists, and a run folder is never overwritten/) });
    expect(newContext).not.toHaveBeenCalled();
    expect(readdirSync(out)).toEqual([]);
  });
});

describe("proposalFor", () => {
  it("holds a validated plan with its target fingerprint for a view discovery classifies", () => {
    const proposal = proposalFor(SIGN_UP_VIEW, [], { patterns: PATTERNS, rules: RULES });
    expect(proposal).toMatchObject({ format: "ally-ai.proposal/v1", url: SIGN_UP_VIEW.url, evidence: { snapshot: "snapshot.json", screenshot: "screenshot.png" }, facts: { fields: 2 } });
    expect(proposal.discovery).toMatchObject({ kind: "plan", pattern: "pattern.forms.signup", plan: { source: "discovery" } });
    expect(proposal.discovery.kind === "plan" && proposal.discovery.fingerprint.length).toBeGreaterThan(0);
  });

  it("holds the matched entry's version and the signals of it that held, for the approval page", () => {
    const proposal = proposalFor(SIGN_UP_VIEW, [], { patterns: PATTERNS, rules: RULES });
    expect(proposal.discovery).toMatchObject({
      patternVersion: 1,
      held: [
        { fact: "has-fields", weight: 0.2 },
        { fact: "has-submit", weight: 0.2 },
        { purpose: "new-password", weight: 0.4 },
        { purpose: "email", weight: 0.2 },
      ],
    });
  });

  it("holds the question, not a plan, for a view discovery can't classify", () => {
    const proposal = proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES });
    expect(proposal.discovery).toMatchObject({ kind: "question", reason: "not-a-form" });
    expect(proposal.discovery).not.toHaveProperty("plan");
  });
});
