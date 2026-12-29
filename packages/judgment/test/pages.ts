// Inline test pages for the check tests. Every page is written from the rule under test, never
// copied from a fixture (milestone 2 condition 2). Pages are driven through the real capture
// probes and the observations go to the checks.

import { chromium, type Browser, type Page } from "playwright";
import { MemoryEvidenceStore, type ObserveContext } from "@ally-ai/capture";
import type { A11yNode, A11ySnapshot, Observation } from "@ally-ai/shared";
import { judge, MODEL_FREE_CHECKS, NOT_TESTED, type Check, type CheckResult, type RunContext } from "../src/index.ts";
import { rules, severity } from "./fakes.ts";

export const ORIGIN = "https://judgment.test";

export function launch(options: Parameters<typeof chromium.launch>[0] = {}): Promise<Browser> {
  return chromium.launch(options);
}

export interface TestPage {
  page: Page;
  context(scenario: string): ObserveContext;
  close(): Promise<void>;
}

export async function openHtml(browser: Browser, body: string, viewport = { width: 1000, height: 700 }): Promise<TestPage> {
  const browserContext = await browser.newContext({ viewport });
  await browserContext.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  const page = await browserContext.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test page</title></head><body>${body}</body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "text/html", body: html }));
  await page.goto(`${ORIGIN}/`);
  const evidence = new MemoryEvidenceStore("run_check_test");
  const environment = { browser: "chromium", userAgent: "test", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
  return {
    page,
    context: (scenario) => ({ runId: "run_check_test", flowId: `f-${scenario}`, scenario, evidence, environment, steps: 0 }),
    close: () => browserContext.close(),
  };
}

/** The single node with this role and name (or text, when the name is empty). */
export function node(snapshot: A11ySnapshot, role: string, name: string): A11yNode {
  const matches = Object.values(snapshot.nodes).filter((entry) => entry.role === role && (entry.name === name || (!entry.name && entry.text === name)));
  if (matches.length !== 1) throw new Error(`expected one ${role} "${name}", found ${matches.length}`);
  return matches[0]!;
}

export const keyOf = (snapshot: A11ySnapshot, role: string, name: string) => node(snapshot, role, name).key;

/**
 * Runs one check on the observations, after judging them with every model-free check so validation
 * runs too. A model check is judged as well when the test gives it a context (a fake port).
 */
export function run(check: Check, observations: Observation[], context?: RunContext): CheckResult[] {
  const checks = check.usesModel && context ? [...MODEL_FREE_CHECKS, check] : MODEL_FREE_CHECKS;
  judge({ runId: "run_check_test", observations, checks, rules, severity, notTested: NOT_TESTED, ...(context ? { model: context.model() } : {}) });
  const rule = rules.get(check.ruleId, check.ruleVersion);
  if (!rule) throw new Error(`no rule ${check.ruleId} v${check.ruleVersion}`);
  return check.run(observations, rule, context);
}

/** Verdicts by the cited element's name (or text), page-wide results under "page". */
export function verdicts(results: CheckResult[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const result of results) {
    const node = result.element ? result.element.snapshot.nodes[result.element.key]! : undefined;
    const label = node ? node.name || node.text || node.role : "page";
    (out[label] ??= []).push(result.verdict);
  }
  return out;
}

/** A sign-up form's styles, shared by pages that need a visible field border to change. */
export const FIELD_CSS = `
  <style>
    body { font: 16px sans-serif; margin: 24px; }
    input { display: block; margin: 4px 0 12px; padding: 6px; border: 1px solid rgb(120, 120, 120); background: rgb(255, 255, 255); }
    input.bad { border: 2px solid rgb(200, 0, 0); }
    input.good { border: 2px solid rgb(0, 150, 0); }
  </style>`;
