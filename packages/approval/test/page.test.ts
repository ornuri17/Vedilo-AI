// The approval page as built, without a browser: what each kind of proposal renders, that every
// value is escaped, that the only script is the page script named by its hash, and the copy keyed
// by the closed vocabularies.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Candidate } from "@vedilo/capture";
import type { PlanFlow } from "@vedilo/shared";
import { flowCopy, flowCriteria, NO_CANDIDATES, PAGE_SCRIPT, renderApprovalPage, shellWord, signalWords, skippedWhy, TITLES } from "../src/page.ts";
import { proposalFor, type Proposal } from "../src/plan.ts";
import { NOT_A_FORM_VIEW, PATTERNS, RULES, SIGN_UP_VIEW } from "./helpers.ts";

const DIR = "/tmp/runs/sign-up";
const HOSTILE = `"><script>alert(1)</script><img src=x onerror=alert(2)>`;

const candidate = (text: string): Candidate => ({ id: "c1", tag: "div", text, bounds: { x: 10, y: 20, width: 100, height: 30 }, cues: ["text-not-in-tree"] });
const planProposal = (candidates: Candidate[] = []) => proposalFor(SIGN_UP_VIEW, candidates, { patterns: PATTERNS, rules: RULES });
const page = (proposal: Proposal, dir = DIR) => renderApprovalPage({ proposal, screenshot: Buffer.from("png"), dir });

const scripts = (html: string) => [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const policy = (html: string) => /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] ?? "";

describe("a plan proposal's page", () => {
  it("ticks every flow, checks no match radio, and counts n of n", () => {
    const proposal = planProposal();
    const n = proposal.discovery.kind === "plan" ? proposal.discovery.plan.flows.length : 0;
    const html = page(proposal);
    expect((html.match(/type="checkbox" name="flow"/g) ?? []).length).toBe(n);
    expect((html.match(/type="checkbox" name="flow"[^>]* checked/g) ?? []).length).toBe(n);
    expect(html).not.toMatch(/type="radio"[^>]* checked/);
    expect(html).toContain(`${n} of ${n} flows chosen`);
    expect(html).toContain(`<title>${TITLES.plan}</title>`);
  });

  it("has one script, the page script, and a policy that allows only it, by its hash", () => {
    const html = page(planProposal());
    expect(scripts(html)).toEqual([PAGE_SCRIPT]);
    const hash = createHash("sha256").update(PAGE_SCRIPT, "utf8").digest("base64");
    expect(policy(html)).toBe(`default-src 'none'; script-src 'sha256-${hash}'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`);
    expect(html).not.toMatch(/<link\b|\bsrc="(?!data:)|https?:\/\/(?!127\.0\.0\.1:4100)/);
  });

  it("names the held signals, the pattern and its version, and the numbers classification uses", () => {
    const html = page(planProposal());
    expect(html).toContain("What Vedilo saw that fits a sign-up form:");
    expect(html).toContain("A field for a new password");
    expect(html).toContain("Is this a sign-up form?");
    expect(html).toContain("Vedilo needs 70% or more, and 10 points ahead of any other kind. Pattern <code>pattern.forms.signup</code>, version 1.");
  });

  it("escapes page text, the URL and the run folder, so none of it is markup", () => {
    const proposal = { ...planProposal([candidate(HOSTILE)]), url: `http://127.0.0.1:4100/${HOSTILE}` };
    const html = page(proposal, `/tmp/${HOSTILE}`);
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(scripts(html)).toHaveLength(1);
  });

  it("says when nothing is missing from the tree, with the short alt text", () => {
    const html = page(planProposal());
    expect(html).toContain(NO_CANDIDATES);
    expect(html).toContain(`alt="Screenshot of the view as Vedilo captured it at 1280 by 800."`);
    expect(html).toContain("Seen on screen, missing from the tree (0)");
  });

  it("is the same bytes for the same input", () => {
    expect(page(planProposal([candidate("Continue")]))).toBe(page(planProposal([candidate("Continue")])));
  });
});

describe("a question or reason proposal's page", () => {
  it("renders no checkbox, no radio, no button and no script for a question, and shows the run command", () => {
    const html = page(proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES }));
    expect(html).not.toMatch(/<input|<button|<textarea|<script/);
    expect(html).toContain(`<title>${TITLES.none}</title>`);
    expect(html).toContain("This view has no form fields, and Vedilo plans only form views so far.");
    expect(html.replace(/<[^>]+>/g, "")).toContain(`npm run discover -- run --dir ${DIR}`);
    expect(policy(html)).not.toContain("script-src");
  });

  it("lists the scored kinds of an ambiguous question", () => {
    const base = proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES });
    const scores = [
      { pattern: "pattern.forms.signup", confidence: 0.8, held: [] },
      { pattern: "pattern.forms.other", confidence: 0.75, held: [] },
    ];
    const html = page({ ...base, discovery: { kind: "question", reason: "ambiguous", question: "Which one?", candidates: scores, scores } });
    expect(html).toContain("Two kinds match almost equally, so Vedilo asks instead of guessing.");
    expect(html).toContain("<li>Sign-up form: 80% match</li>");
    expect(html).toContain("<li><code>pattern.forms.other</code>: 75% match</li>");
  });

  it("lists a reason's issues as escaped text in a disclosure, with no other control", () => {
    const base = proposalFor(NOT_A_FORM_VIEW, [], { patterns: PATTERNS, rules: RULES });
    const html = page({ ...base, discovery: { kind: "reason", code: "invalid-plan", reason: "invalid", issues: [HOSTILE, "second"] } });
    expect(html).toContain("The plan built for this view didn&#39;t pass Vedilo&#39;s own checks.");
    expect(html).toContain("<summary>Why (2)</summary>");
    expect(html).not.toMatch(/<input|<button|<textarea|<script/);
    expect(html).not.toContain("<script>alert");
  });
});

describe("the page's words", () => {
  it.each([
    ["/tmp/runs/a-1.b_c", "/tmp/runs/a-1.b_c"],
    ["/tmp/my runs", "'/tmp/my runs'"],
    ["Zoë O'Brien", "'Zoë O'\\''Brien'"],
    ["", "''"],
  ])("quotes %j for a POSIX shell as %s", (word, quoted) => {
    expect(shellWord(word)).toBe(quoted);
  });

  it("words each kind of signal", () => {
    expect(signalWords({ fact: "has-submit", weight: 0.2 })).toBe("A submit button");
    expect(signalWords({ purpose: "postal-code", weight: 0.2 })).toBe("A field for postal code");
    expect(signalWords({ fields: { min: 2 }, weight: 0.1 })).toBe("2 or more fields");
    expect(signalWords({ fields: { max: 3 }, weight: 0.1 })).toBe("3 fields or fewer");
    expect(signalWords({ fields: { min: 1, max: 3 }, weight: 0.1 })).toBe("1 to 3 fields");
  });

  it("words why an intent wasn't planned", () => {
    expect(skippedWhy({ pattern: "p", scenario: "fill-form", missing: ["has-fields"] })).toBe("needs form fields, and this view has none");
    expect(skippedWhy({ pattern: "p", scenario: "next-step", missing: [], needsScenario: "valid-submit" })).toBe(`runs only as part of "Complete the form", which isn't planned`);
    expect(skippedWhy({ pattern: "p", scenario: "open-dialog", missing: [], noTargets: true })).toBe("Vedilo found no button on this view that it can tell apart from the others");
  });

  it("tags a flow by its strictest step and names a target, cut at 80 characters", () => {
    const proposal = planProposal();
    const flows = proposal.discovery.kind === "plan" ? proposal.discovery.plan.flows : [];
    const byId = (id: string) => flows.find((flow) => flow.id === id)!;
    expect(flowCopy(byId("initial-state"))).toMatchObject({ tag: "Reads only", warn: false, group: "read" });
    expect(flowCopy(byId("empty-submit"))).toMatchObject({ title: "Submit the form empty", tag: "Submits the form", warn: true, group: "form" });
    expect(flowCopy(byId("initial-state-pointer-1"))).toMatchObject({ title: `Click "Continue with a code" with the mouse`, tag: "May change the page", group: "single" });
    const pointer = byId("initial-state-pointer-1");
    const long: PlanFlow = { ...pointer, steps: pointer.steps.map((step) => ({ ...step, target: { role: "generic", name: "x".repeat(120) } })) };
    expect(flowCopy(long).title).toBe(`Click "${"x".repeat(80)}…" with the mouse`);
    const account: PlanFlow = { ...byId("empty-submit"), steps: byId("empty-submit").steps.map((step) => ({ ...step, risk: "account_change" as const })) };
    expect(flowCopy(account)).toMatchObject({ tag: "Changes the account: account change", warn: true });
    expect(flowCriteria(byId("empty-submit"))).toEqual([...new Set(byId("empty-submit").steps.flatMap((step) => step.expect.map((item) => item.wcag)))]);
  });
});
