// The site run (decision 0043, points 5, 7 and 8; decision 0060). In order:
//   1. crawl the loopback site (cap 100, crawl.ts) and group its pages into templates (templates.ts);
//   2. plan each fetched page: a template's representative gets discovery's plan, or the flows of the
//      entries every view gets (views/any-view) when discovery asks a question or gives a reason,
//      which is kept in the results; every other page gets the initial-state flow only;
//   3. run each plan with the executor under a loopback fixture approval, as the benchmark harness
//      does (written here: fixtures/ is not imported);
//   4. judge each page's observations with the rules in kb/rules, and judgeSite over every page's links;
//   5. fold a defect seen on many pages of one template into one finding with its pages (fold.ts);
//   6. validate the results and write site-results.json.
//
// Every request of a run stays on the start URL's origin, off the paths robots.txt disallows, and a
// page's top frame only ever loads a page the crawl fetched: a link to another origin and a page past
// the cap are never requested (guardRun). A flow that can't complete is a TestFailure, never a finding.

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type Route } from "playwright";
import { captureTree, LocalEvidenceStore, MEDIA_LAUNCH_ARGS, MemoryEvidenceStore, pageIdFor, resolveTarget, scrubText, type EvidenceStore } from "@vedilo/capture";
import { discoverPlan, planFromEntries, universalPatterns, type Discovery } from "@vedilo/discovery";
import { runPlan, type PageSession, type PlanRun } from "@vedilo/executor";
import { CHECKS, defaultModelPort, judge, judgeSite, NOT_TESTED, type Check, type ModelPort } from "@vedilo/judgment";
import { loadGuards, loadPatterns, loadRules, loadSeverity, type Guards, type PatternEntry, type RuleRegistry, type SeverityMap } from "@vedilo/kb";
import {
  pageTested,
  planHash,
  validateSiteResults,
  type A11ySnapshot,
  type EvidenceRef,
  type Environment,
  type Finding,
  type PageTest,
  type Plan,
  type PlanApproval,
  type SitePage,
  type SiteResults,
  type TestFailure,
  type ValidPlan,
  type ValidSiteResults,
} from "@vedilo/shared";
import { crawl, isLoopbackUrl, pageCap, type CrawlResult } from "./crawl.ts";
import { foldFindings, type JudgedPage } from "./fold.ts";
import { abort, closeOtherHostSockets, fetchChain, parse, refuse } from "./guard.ts";
import { groupTemplates } from "./templates.ts";

export const SITE_RESULTS_FILE = "site-results.json";
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const DEFAULT_NAVIGATION_TIMEOUT_MS = 15_000;
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** What a site run reads from kb/: the rules, the pattern entries, the guards and the severity map. */
export interface SiteKnowledge {
  rules: RuleRegistry;
  patterns: PatternEntry[];
  guards: Guards;
  severity: SeverityMap;
}

/** The knowledge in a kb/ folder (the repository's by default); throws when any part doesn't load. */
export function loadSiteKnowledge(kbDir = join(ROOT, "kb")): SiteKnowledge {
  const rules = loadRules(join(kbDir, "rules"));
  if (rules.issues.length > 0) throw new Error(`the rules don't load: ${rules.issues.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  const patterns = loadPatterns(join(kbDir, "patterns"), rules.registry);
  if (!patterns.ok) throw new Error(`the pattern entries don't load: ${patterns.issues.join("; ")}`);
  const guards = loadGuards(join(kbDir, "guards"));
  if (!guards.ok) throw new Error(`the guards don't load: ${guards.issues.join("; ")}`);
  const severity = loadSeverity(join(kbDir, "severity"), rules.registry);
  if (!severity.ok) throw new Error(`the severity map doesn't load: ${severity.issues.join("; ")}`);
  return { rules: rules.registry, patterns: patterns.patterns, guards: guards.guards, severity: severity.map };
}

export interface SiteRunOptions {
  /** A new folder for site-results.json and the evidence; refused when it exists. Nothing is written without it. */
  out?: string;
  /** At most 100 (crawl.ts); a caller may only lower it. */
  maxPages?: number;
  /** A Chromium browser to run in; one is launched and closed when absent. */
  browser?: Browser;
  /** Defaults to the repository's kb/. */
  knowledge?: SiteKnowledge;
  /** The page checks judge runs; CHECKS by default. */
  checks?: Check[];
  /** A model port for each page, so the call cap is per page as in the harness; the default port by default. */
  model?: () => ModelPort;
  runId?: string;
  viewport?: { width: number; height: number };
  /** The limit for each page load, in ms. */
  navigationTimeoutMs?: number;
}

export interface SiteRun {
  results: ValidSiteResults;
  /** The file written, when `out` was given. */
  file?: string;
  crawl: CrawlResult;
}

/** Whether a URL is one a site run may start from: loopback http(s), with no user name or password. */
export function checkStartUrl(text: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: `${JSON.stringify(text)} isn't a URL` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: `only http and https URLs are opened, not ${url.protocol}` };
  if (url.username || url.password) return { ok: false, reason: "the URL holds a user name or password; use a test account instead" };
  if (!isLoopbackUrl(url)) return { ok: false, reason: `${url.hostname} isn't a loopback host: a site run opens only localhost, 127.0.0.0/8 and [::1] for now (decision 0040, point 6)` };
  return { ok: true, url };
}

/**
 * The run id of a run that is given none: `site-` and the UTC time to the second, as
 * `site-2026-12-31-14-30-05`. It goes into every plan id, and a plan may hold no run of six digits
 * (validatePlan's secret check), so the parts are split by dashes: the longest run is the year's
 * four. Ids sort by time, as the folders under runs/ named after them do (decision #232).
 */
export function defaultRunId(now: Date = new Date()): string {
  return `site-${now.toISOString().slice(0, 19).replace(/[T:]/g, "-")}`;
}

/** The test of one fetched page, and what judging it gave. */
interface PageOutcome {
  test: PageTest;
  findings: Finding[];
  scenarios: Record<string, string>;
  /** For judgeSite: refs to the page's scrubbed tree and link facts. */
  evidence: EvidenceRef[];
  search: boolean;
}

/**
 * Crawls, plans, runs, judges and folds a loopback site, and writes site-results.json into `out`.
 * Throws before any request for a start URL that isn't loopback, a `maxPages` below 1 or an `out`
 * that exists. A run that throws later removes the `out` folder it made.
 */
export async function runSite(startUrl: string, options: SiteRunOptions = {}): Promise<SiteRun> {
  const start = checkStartUrl(startUrl);
  if (!start.ok) throw new Error(`runSite: refusing ${startUrl}: ${start.reason}`);
  pageCap(options.maxPages);
  const out = options.out === undefined ? undefined : resolve(options.out);
  if (out !== undefined && existsSync(out)) throw new Error(`runSite: ${out} already exists, and a run folder is never overwritten`);
  const knowledge = options.knowledge ?? loadSiteKnowledge();
  const runId = options.runId ?? defaultRunId();
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const timeout = options.navigationTimeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS;

  const browser = options.browser ?? (await chromium.launch({ args: [...MEDIA_LAUNCH_ARGS] }));
  let created = false;
  try {
    if (out !== undefined) {
      // Not recursive for the folder itself, so a folder made since the check above is refused, never used.
      mkdirSync(dirname(out), { recursive: true });
      mkdirSync(out);
      created = true;
    }
    const crawled = await crawl(start.url.href, { browser, navigationTimeoutMs: timeout, ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}) });
    const templates = groupTemplates(crawled.pages, crawled.structures);
    const representatives = new Set(templates.map((template) => template.representative));
    const origin = start.url.origin;
    const pagePaths = new Set(crawled.pages.flatMap((page) => crawled.requestPath(page.id) ?? []));
    const environment: Environment = { browser: `chromium ${browser.version()}`, userAgent: "", viewport, locale: "en-US", timezone: "UTC", featureFlags: [] };
    const notFetched = new Set(crawled.pages.filter((page) => !page.fetched).map((page) => page.id));
    const context: RunContext = { browser, origin, viewport, timeout, environment, knowledge, runId, guard: { origin, allows: crawled.allows, pagePaths, notFetched, timeout }, options };

    const outcomes = new Map<string, PageOutcome>();
    let index = 0;
    for (const page of crawled.pages) {
      if (!page.fetched) continue;
      index += 1;
      // One evidence folder per page, named by its place in the crawl, never by its path.
      const ref = `page-${String(index).padStart(3, "0")}`;
      const evidence = out !== undefined ? new LocalEvidenceStore(join(out, "evidence"), ref) : new MemoryEvidenceStore(ref);
      outcomes.set(page.id, await testPage(context, { page, ref, representative: representatives.has(page.id) }, crawled, evidence));
    }

    const judged: JudgedPage[] = crawled.pages.flatMap((page) => {
      const outcome = outcomes.get(page.id);
      return outcome && page.template ? [{ page: page.id, template: page.template, findings: outcome.findings, scenarios: outcome.scenarios }] : [];
    });
    const site = outcomes.size === 0
      ? { findings: [] }
      : judgeSite({
          runId,
          truncated: crawled.capped,
          pages: crawled.pages.map((page) => {
            const outcome = outcomes.get(page.id);
            return outcome ? { page, links: crawled.links[page.id] ?? [], evidence: outcome.evidence, search: outcome.search } : { page };
          }),
        });

    const pages: SitePage[] = crawled.pages.map((page) => {
      const outcome = outcomes.get(page.id);
      return outcome ? { ...page, test: outcome.test } : { ...page };
    });
    const results: SiteResults = {
      pages,
      templates,
      findings: foldFindings(runId, judged).map(scrubFinding),
      coverage: { pagesFound: pages.length, pagesTested: pages.filter(pageTested).length, templates: templates.length },
      siteFindings: site.findings.map(scrubFinding),
      skipped: crawled.skipped,
      ambiguous: crawled.ambiguous,
    };
    const validation = validateSiteResults(results, knowledge.rules);
    if (!validation.ok) throw new Error(`runSite produced invalid site results: ${validation.issues.map((issue) => `${issue.code} at ${issue.path}: ${issue.message}`).join("; ")}`);
    if (out === undefined) return { results: validation.value, crawl: crawled };
    const file = join(out, SITE_RESULTS_FILE);
    writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`, { flag: "wx" });
    return { results: validation.value, file, crawl: crawled };
  } catch (error) {
    // A run that throws leaves no folder behind, so the same `out` can be given again. Only the
    // folder this run made is removed.
    if (created && out !== undefined) rmSync(out, { recursive: true, force: true });
    throw error;
  } finally {
    if (!options.browser) await browser.close();
  }
}

interface RunContext {
  browser: Browser;
  origin: string;
  viewport: { width: number; height: number };
  timeout: number;
  environment: Environment;
  knowledge: SiteKnowledge;
  runId: string;
  guard: GuardSetup;
  options: SiteRunOptions;
}

/** Opens a page, plans it, runs the plan and judges what was observed. Never throws for the page's own behaviour. */
async function testPage(context: RunContext, { page, ref, representative }: { page: SitePage; ref: string; representative: boolean }, crawled: CrawlResult, evidence: EvidenceStore): Promise<PageOutcome> {
  const { runId, knowledge } = context;
  // Link facts are what the site checks compare, so they are evidence of every site finding.
  const linksRef = await evidence.putJson("tree_diff", "links.json", crawled.links[page.id] ?? []);
  const path = crawled.requestPath(page.id);
  // No plan: one test failure, on the step that stopped (opening the page, or planning it).
  const none = (flowId: "open-page" | "plan", detail: string, refs: EvidenceRef[] = [linksRef]): PageOutcome => ({
    test: { plan: "none", flows: [], rules: [], testFailures: [{ runId, flowId, stepId: "s0", reason: "environment_error", detail: scrubText(detail), evidence: refs }] },
    findings: [],
    scenarios: {},
    evidence: refs,
    search: false,
  });
  if (path === undefined) return none("open-page", `the crawl kept no path for ${page.id}, so it can't be opened again`);
  const url = `${context.origin}${path}`;
  const open = () => openPage(context, url);

  let snapshot: A11ySnapshot;
  try {
    const session = await open();
    try {
      ({ snapshot } = await captureTree(session.page));
    } finally {
      await session.close();
    }
  } catch (error) {
    return none("open-page", `the page didn't open again: ${firstLine(error)}`);
  }
  const snapshotRef = await evidence.putSnapshot("page.json", snapshot);
  const pageEvidence = [snapshotRef, linksRef];
  const search = Object.values(snapshot.nodes).some((node) => node.role === "search" || node.role === "searchbox");

  const createdAt = new Date().toISOString();
  const planned = planPage(snapshot, representative, knowledge, { planId: `plan_${runId}_${ref}`, url, createdAt });
  if (planned.discovery.kind !== "plan") return { ...none("plan", `no plan could be built: ${planned.discovery.reason} ${planned.discovery.issues.join("; ")}`, pageEvidence), search };
  const plan = planned.discovery.plan;
  const approval = fixtureApproval(plan, snapshot, createdAt);

  let run: PlanRun;
  try {
    run = await runPlan(plan, approval, { runId, open, evidence, environment: context.environment, guards: knowledge.guards });
  } catch (error) {
    // The executor stopped outside a flow, for example a page that didn't open for a flow: every flow is a test failure.
    const detail = scrubText(`the executor stopped: ${firstLine(error)}`);
    run = {
      flows: plan.flows.map((flow) => ({ flowId: flow.id, scenario: flow.scenario, status: "test_failure" as const })),
      observations: [],
      testFailures: plan.flows.map((flow): TestFailure => ({ runId, flowId: flow.id, stepId: "s0", reason: "environment_error", detail, evidence: pageEvidence })),
      traces: [],
    };
  }
  const { findings } = judge({ runId, observations: run.observations, checks: context.options.checks ?? CHECKS, rules: knowledge.rules, severity: knowledge.severity, model: (context.options.model ?? defaultModelPort)(), notTested: NOT_TESTED });
  const rules = new Map<string, { id: string; version: number }>();
  for (const flow of plan.flows) {
    for (const step of [...flow.steps, ...(flow.onNewView ?? [])]) for (const { rule } of step.expect) rules.set(`${rule.id}@${rule.version}`, { id: rule.id, version: rule.version });
  }
  const test: PageTest = {
    plan: planned.kind,
    pattern: plan.target.classification,
    ...(planned.noDiscoveryPlan ? { noDiscoveryPlan: planned.noDiscoveryPlan } : {}),
    flows: run.flows.map((flow) => ({ id: flow.flowId, scenario: flow.scenario, status: flow.status })),
    rules: [...rules.values()],
    testFailures: run.testFailures.map((failure) => ({ ...failure, detail: scrubText(failure.detail) })),
  };
  return { test, findings, scenarios: Object.fromEntries(plan.flows.map((flow) => [flow.id, flow.scenario])), evidence: pageEvidence, search };
}

interface PlannedPage {
  kind: Exclude<PageTest["plan"], "none">;
  discovery: Exclude<Discovery, { kind: "question" }>;
  noDiscoveryPlan?: PageTest["noDiscoveryPlan"];
}

/**
 * The plan of decision 0043, point 5. A representative: discovery's plan, else the flows of the
 * entries every view gets, with discovery's question or reason kept. Every other page: the
 * initial-state intents of those entries, with no pointer flows, so only the `initial-state` flow.
 */
export function planPage(snapshot: A11ySnapshot, representative: boolean, knowledge: Pick<SiteKnowledge, "rules" | "patterns" | "guards">, ids: { planId: string; url: string; createdAt: string }): PlannedPage {
  const base = { rules: knowledge.rules, limits: knowledge.guards.budgets.plan, ...ids };
  const universal = universalPatterns(knowledge.patterns).sort((a, b) => a.id.localeCompare(b.id));
  const classification = { pattern: universal.map((entry) => entry.id).join("+") || "none", confidence: 0 };
  if (!representative) {
    const initialOnly = universal.flatMap((entry) => {
      const intents = entry.intents.filter((intent) => intent.scenario === "initial-state");
      return intents.length > 0 ? [{ ...entry, intents }] : [];
    });
    return { kind: "initial-state", discovery: planFromEntries(snapshot, initialOnly, { ...base, classification, maxPointerCandidates: 0 }) };
  }
  const discovered = discoverPlan(snapshot, { ...base, patterns: knowledge.patterns });
  if (discovered.kind === "plan") return { kind: "discovery", discovery: discovered };
  const noDiscoveryPlan =
    discovered.kind === "question"
      ? { kind: "question" as const, code: discovered.reason, text: scrubText(discovered.question) }
      : { kind: "reason" as const, code: discovered.code, text: scrubText([discovered.reason, ...discovered.issues].join(" ")) };
  return { kind: "any-view", discovery: planFromEntries(snapshot, universal, { ...base, classification }), noDiscoveryPlan };
}

/**
 * The approval a site run records for a plan it runs on a loopback page: kind "fixture", bound to the
 * plan's hash, with the fingerprint of every plan target as it resolves on the planned view, as the
 * benchmark harness writes it (fixtures/harness/src/planner.ts). The executor compares the
 * fingerprint with the live view before acting, so a page that changed voids the approval.
 */
export function fixtureApproval(plan: Plan | ValidPlan, snapshot: A11ySnapshot, approvedAt: string): PlanApproval {
  const fingerprint: PlanApproval["fingerprint"] = [];
  const seen = new Set<string>();
  for (const flow of plan.flows) {
    for (const step of flow.steps) {
      if (!step.target) continue;
      const id = JSON.stringify(step.target);
      if (seen.has(id)) continue;
      seen.add(id);
      const resolution = resolveTarget(snapshot, step.target);
      if (resolution.ok) fingerprint.push({ target: step.target, key: resolution.key });
    }
  }
  return { planHash: planHash(plan), kind: "fixture", approvedBy: "site-run", approvedAt, fingerprint };
}

/** A page of the site, freshly loaded in a new guarded browser context. */
async function openPage(context: RunContext, url: string): Promise<PageSession> {
  const browserContext = await context.browser.newContext({ viewport: context.viewport, locale: "en-US", timezoneId: "UTC", serviceWorkers: "block", acceptDownloads: false });
  try {
    await browserContext.grantPermissions(["clipboard-read", "clipboard-write"], { origin: context.origin });
    await guardRun(browserContext, context.guard);
    const page = await browserContext.newPage();
    page.setDefaultNavigationTimeout(context.timeout);
    if (!context.environment.userAgent) context.environment.userAgent = await page.evaluate(() => navigator.userAgent);
    await page.goto(url);
    return { page, close: () => browserContext.close() };
  } catch (error) {
    await browserContext.close().catch(() => undefined);
    throw error;
  }
}

interface GuardSetup {
  origin: string;
  /** robots.txt's answer, as the crawl read it. */
  allows(pathAndQuery: string): boolean;
  /** The raw paths of the pages the crawl fetched: the only documents a page's top frame may load. */
  pagePaths: ReadonlySet<string>;
  /** The ids of the pages found but not fetched (cap or robots): never requested, not even by a page's script. */
  notFetched: ReadonlySet<string>;
  /** The limit for each request of a redirect chain, in ms. */
  timeout: number;
}

/**
 * Routes every request of a run's context. Another origin is aborted, and so is a path robots.txt
 * disallows (a navigation there is refused with a 204, so the page keeps its document), and so is any
 * request for a page the crawl found but didn't fetch, a script's fetch included. A top-frame GET
 * navigation may only load a page the crawl fetched, so a page past the cap or one never found is
 * never requested; a form's POST may go to any allowed path of the origin. A browser follows a
 * redirect without asking the route again, so no redirect is ever handed to the browser: the route
 * walks the chain itself (fetchChain), checks every hop with the same rules before requesting it, and
 * fulfills the last response. WebSockets to another host are closed.
 */
async function guardRun(context: BrowserContext, setup: GuardSetup): Promise<void> {
  const { origin } = setup;
  await closeOtherHostSockets(context, new URL(origin).host);
  await context.route("**/*", async (route: Route) => {
    const request = route.request();
    const navigation = request.isNavigationRequest();
    const topFrame = navigation && request.frame().parentFrame() === null;
    const allowed = (url: URL | undefined, method: string) => {
      if (!url || url.origin !== origin || !setup.allows(url.pathname + url.search) || setup.notFetched.has(pageIdFor(url))) return false;
      return !(topFrame && method === "GET" && !setup.pagePaths.has(url.pathname));
    };
    const refuseOrAbort = () => (navigation ? refuse(route) : abort(route));
    if (!allowed(parse(request.url()), request.method())) return refuseOrAbort();
    const chain = await fetchChain(route, context.request, allowed, setup.timeout);
    if (chain.kind === "refused") return refuseOrAbort();
    if (chain.kind === "error") return abort(route);
    return route.fulfill({ response: chain.response }).catch(() => undefined);
  });
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";
}

/** A finding's page-derived text, scrubbed: names, text, tree paths, what was observed and assumed. */
function scrubFinding(finding: Finding): Finding {
  const scrubbed: Finding = {
    ...finding,
    expected: scrubText(finding.expected),
    observed: scrubText(finding.observed),
    assumptions: finding.assumptions.map(scrubText),
  };
  if (finding.element) {
    scrubbed.element = { ...finding.element, name: scrubText(finding.element.name), treePath: scrubText(finding.element.treePath) };
    if (finding.element.text !== undefined) scrubbed.element.text = scrubText(finding.element.text);
  }
  if (finding.suggestedFix !== undefined) scrubbed.suggestedFix = scrubText(finding.suggestedFix);
  return scrubbed;
}
