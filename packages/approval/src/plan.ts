// The `plan` command (decision 0051; #68, Card 6). It opens one loopback URL, perceives the view
// (the accessibility tree, a screenshot and the candidates of #106), runs discovery (discoverPlan,
// #108) and writes a proposal into a new run folder: a validated plan with its target fingerprint,
// the question discovery asks, or the reason it proposes nothing. It never overwrites: a folder
// that exists is refused before the page is opened. v1 opens loopback pages only (decision 0040,
// 6), and every request the page makes to another host is aborted.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { captureTree, listCandidates, screenshot, scrubSnapshot, type Candidate } from "@ally-ai/capture";
import { discoverPlan, viewFacts, type Discovery } from "@ally-ai/discovery";
import type { InputPurpose, PatternEntry, RuleRegistry, ViewFact } from "@ally-ai/kb";
import type { A11ySnapshot, FingerprintEntry, PlanLimits } from "@ally-ai/shared";
import { targetFingerprint } from "./fingerprint.ts";

export const PROPOSAL_FORMAT = "ally-ai.proposal/v1";
export const PROPOSAL_FILE = "proposal.json";
export const SNAPSHOT_FILE = "snapshot.json";
export const SCREENSHOT_FILE = "screenshot.png";
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };

/** What code settled about the view, with no page text: the facts classification and the examples use. */
export interface ProposalFacts {
  has: Record<ViewFact, boolean>;
  purposes: InputPurpose[];
  fields: number;
}

/** Discovery's answer as the proposal holds it: a plan comes with its target fingerprint. */
export type ProposedDiscovery = Exclude<Discovery, { kind: "plan" }> | (Extract<Discovery, { kind: "plan" }> & { fingerprint: FingerprintEntry[] });

export interface Proposal {
  format: typeof PROPOSAL_FORMAT;
  url: string;
  takenAt: string;
  viewport: { width: number; height: number };
  /** File names in the run folder. The snapshot there is scrubbed. */
  evidence: { snapshot: string; screenshot: string };
  facts: ProposalFacts;
  /** Visible but missing from the tree (#106). Shown to the person, never a finding. */
  candidates: Candidate[];
  discovery: ProposedDiscovery;
}

/** Whether a URL is one v1 may open: http or https on localhost, 127.0.0.0/8 or [::1], with no credentials. */
export function checkLoopbackUrl(text: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: `${JSON.stringify(text)} isn't a URL` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: `only http and https URLs are opened, not ${url.protocol}` };
  if (url.username || url.password) return { ok: false, reason: "the URL holds a user name or password; use a test account instead" };
  if (!isLoopbackHost(url.hostname)) return { ok: false, reason: `${url.hostname} isn't a loopback host: v1 opens only localhost, 127.0.0.0/8 and [::1]` };
  return { ok: true, url };
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** A request the page may make: to a loopback host, or one that doesn't leave the browser. */
function allowedRequest(text: string): boolean {
  try {
    const url = new URL(text);
    if (url.protocol === "data:" || url.protocol === "blob:" || url.protocol === "about:") return true;
    return (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "ws:" || url.protocol === "wss:") && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

export interface PlanOptions {
  url: string;
  out: string;
  patterns: readonly PatternEntry[];
  rules: RuleRegistry;
  limits?: PlanLimits;
  viewport?: { width: number; height: number };
  /** A browser to open the page in; one is launched and closed when absent. */
  browser?: Browser;
}

export type PlanResult = { ok: true; dir: string; proposal: Proposal } | { ok: false; reason: string };

/** The proposal for a captured view: discovery's answer, the facts and the candidates. Pure, so tests can build one from a written snapshot. */
export function proposalFor(snapshot: A11ySnapshot, candidates: Candidate[], options: Pick<PlanOptions, "patterns" | "rules" | "limits">): Proposal {
  const discovered = discoverPlan(snapshot, { patterns: options.patterns, rules: options.rules, ...(options.limits ? { limits: options.limits } : {}) });
  const discovery: ProposedDiscovery = discovered.kind === "plan" ? { ...discovered, fingerprint: targetFingerprint(discovered.plan, snapshot) } : discovered;
  const facts = viewFacts(snapshot);
  return {
    format: PROPOSAL_FORMAT,
    url: snapshot.url,
    takenAt: snapshot.takenAt,
    viewport: snapshot.viewport,
    evidence: { snapshot: SNAPSHOT_FILE, screenshot: SCREENSHOT_FILE },
    facts: { has: facts.has, purposes: facts.purposes, fields: facts.fields.length },
    candidates,
    discovery,
  };
}

export async function planView(options: PlanOptions): Promise<PlanResult> {
  const checked = checkLoopbackUrl(options.url);
  if (!checked.ok) return { ok: false, reason: `refusing ${options.url}: ${checked.reason}` };
  const dir = resolve(options.out);
  if (existsSync(dir)) return { ok: false, reason: `${dir} already exists, and a run folder is never overwritten; pass a new --out` };

  const browser = options.browser ?? (await chromium.launch());
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  let captured: { snapshot: A11ySnapshot; candidates: Candidate[]; screenshot: Buffer };
  try {
    const context = await browser.newContext({ viewport, locale: "en-US", timezoneId: "UTC" });
    try {
      await context.route("**/*", (route) => (allowedRequest(route.request().url()) ? route.fallback() : route.abort("blockedbyclient")));
      const page = await context.newPage();
      await page.goto(checked.url.href);
      const landed = checkLoopbackUrl(page.url());
      if (!landed.ok) return { ok: false, reason: `refusing the page: it ended on another address (${landed.reason})` };
      const { snapshot } = await captureTree(page);
      const candidates = await listCandidates(page);
      // The viewport, as the person sees the view, through capture's helper like every screenshot.
      const shot = await screenshot(page, { clip: { x: 0, y: 0, ...viewport }, caret: "hide" });
      captured = { snapshot, candidates, screenshot: shot };
    } finally {
      await context.close();
    }
  } catch (error) {
    return { ok: false, reason: `the view couldn't be captured: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  } finally {
    if (!options.browser) await browser.close();
  }

  const proposal = proposalFor(captured.snapshot, captured.candidates, options);
  mkdirSync(dirname(dir), { recursive: true });
  try {
    // Not recursive, so a folder made since the check above is refused, not written into.
    mkdirSync(dir);
  } catch {
    return { ok: false, reason: `${dir} already exists, and a run folder is never overwritten; pass a new --out` };
  }
  writeFileSync(join(dir, SNAPSHOT_FILE), `${JSON.stringify(scrubSnapshot(captured.snapshot), null, 2)}\n`, { flag: "wx" });
  writeFileSync(join(dir, SCREENSHOT_FILE), captured.screenshot, { flag: "wx" });
  writeFileSync(join(dir, PROPOSAL_FILE), `${JSON.stringify(proposal, null, 2)}\n`, { flag: "wx" });
  return { ok: true, dir, proposal };
}
