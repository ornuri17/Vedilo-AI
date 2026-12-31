// Records real runs of Vedilo on the repo's own test pages, for the demo page.
//
//   npx tsx docs/demo/record.ts [--only fx-06,fx-13] [--out docs/demo/data] [--scorecard scorecard.json]
//
// For each page in pages.json it does what a person does with Vedilo: plan the page, approve every
// flow, run the approved plan and build the report. The packages do all the work, unchanged. This
// file only watches: it wraps the browser, notes each key press and pointer move the executor
// sends, keeps the browser's own screencast frames, and asks Chrome's accessibility tree what has
// focus after each key. It writes one folder per page: run.json and frames.mp4.
// It draws nothing on the page and sends no input, so a recorded run finds what an unrecorded one does.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright";
import { approve, planView, runApproved } from "@vedilo/approval";
import { startFixtureServer } from "@vedilo/benchmark";
import { ledgerSummary } from "@vedilo/reporting";
import { CHECKS } from "@vedilo/judgment";
import { loadKnowledge, loadRunKnowledge } from "../../packages/approval/src/cli.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(HERE, "../..");
const WIDTH = 960; // frames are scaled to this width

/** An entry of pages.json. `expect` is what the page must show: a run that finds anything else fails the recording. */
interface DemoPage { fixture: string; name: string; story: string; means: string; show: string; expect: { confirmed: number; suspected: number; stopped?: string } }
interface Focus { role: string; name: string; box?: [number, number, number, number] }
interface Event { at: number; input: "start" | "key" | "type" | "move" | "click" | "result"; label: string; point?: [number, number]; focus?: Focus; frame?: number }
interface Frame { at: number; data: Buffer }
interface Session { events: Event[]; frames: Frame[] }

/** What has focus, from Chrome's accessibility tree and the element's box. Only reads. */
async function focusOf(cdp: CDPSession): Promise<Focus | undefined> {
  try {
    const { result } = await cdp.send("Runtime.evaluate", { expression: "document.activeElement" });
    if (!result.objectId) return undefined;
    const { nodes } = await cdp.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
    const node = nodes[0];
    const role = String(node?.role?.value ?? "none");
    if (role === "RootWebArea" || role === "none" || role === "generic") return { role: "page", name: "" };
    const focus: Focus = { role, name: String(node?.name?.value ?? "") };
    const { model } = await cdp.send("DOM.getBoxModel", { objectId: result.objectId });
    const b = model.border as number[];
    focus.box = [b[0]!, b[1]!, b[2]! - b[0]!, b[5]! - b[1]!].map(Math.round) as Focus["box"];
    return focus;
  } catch {
    return undefined;
  }
}

async function watch(page: Page, context: BrowserContext, session: Session): Promise<void> {
  const cdp = await context.newCDPSession(page);
  cdp.on("Page.screencastFrame", ({ data, sessionId }) => {
    session.frames.push({ at: Date.now(), data: Buffer.from(data, "base64") });
    void cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, everyNthFrame: 1 });
  const note = async (sent: number, event: Omit<Event, "at" | "focus">, withFocus = true) => {
    const entry: Event = { at: sent, ...event };
    session.events.push(entry);
    if (withFocus) {
      const focus = await focusOf(cdp);
      if (focus) entry.focus = focus;
    }
    // The screencast can lag behind a fast run of keys, so each input also gets its own picture.
    const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 85 }).catch(() => undefined);
    if (shot) session.frames.push({ at: Date.now(), data: Buffer.from(shot.data, "base64") });
  };
  const { keyboard, mouse } = page;
  const press = keyboard.press.bind(keyboard);
  const type = keyboard.type.bind(keyboard);
  const move = mouse.move.bind(mouse);
  const click = mouse.click.bind(mouse);
  keyboard.press = async (key, options) => { const sent = Date.now(); await press(key, options); await note(sent, { input: "key", label: key }); };
  keyboard.type = async (text, options) => { const sent = Date.now(); await type(text, options); await note(sent, { input: "type", label: "a made-up test value" }); };
  mouse.move = async (x, y, options) => { const sent = Date.now(); await move(x, y, options); await note(sent, { input: "move", label: "", point: [Math.round(x), Math.round(y)] }, false); };
  // A click can move the whole page, so it is noted before it is sent, and what it did after.
  mouse.click = async (x, y, options) => { await note(Date.now(), { input: "click", label: "", point: [Math.round(x), Math.round(y)] }, false); const sent = Date.now(); await click(x, y, options); await note(sent, { input: "result", label: "" }); };
  session.events.push({ at: Date.now(), input: "start", label: "" });
}

/** The browser the run uses, with every page it opens watched. */
function watched(browser: Browser, sessions: Session[]): Browser {
  return new Proxy(browser, {
    get(target, property) {
      if (property !== "newContext") {
        const value = Reflect.get(target, property) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (options: Parameters<Browser["newContext"]>[0]) => {
        const context = await target.newContext(options);
        const newPage = context.newPage.bind(context);
        context.newPage = async () => {
          const page = await newPage();
          const session: Session = { events: [], frames: [] };
          sessions.push(session);
          await watch(page, context, session);
          return page;
        };
        return context;
      };
    },
  });
}

/** The distinct frames of a page's recording, in the order they are first shown. */
class Frames {
  readonly images: Buffer[] = [];
  private readonly seen = new Map<string, number>();

  add(data: Buffer): number {
    const hash = createHash("sha256").update(data).digest("hex");
    const known = this.seen.get(hash);
    if (known !== undefined) return known;
    this.images.push(data);
    this.seen.set(hash, this.images.length - 1);
    return this.images.length - 1;
  }

  /** One small video, a frame a second, every frame a key frame: the page seeks to a frame by its number. */
  write(file: string, work: string): void {
    this.images.forEach((data, index) => writeFileSync(join(work, `${String(index).padStart(4, "0")}.jpg`), data));
    const made = spawnSync("ffmpeg", ["-v", "error", "-y", "-framerate", "1", "-i", join(work, "%04d.jpg"), "-vf", `scale=${WIDTH}:-2,format=yuv420p`, "-c:v", "libx264", "-g", "1", "-crf", "25", "-movflags", "+faststart", file]);
    if (made.status !== 0) throw new Error(`ffmpeg couldn't write ${file}: ${made.stderr?.toString()}`);
  }
}

/** Gives each event the last frame shown before the next input was sent. */
function withFrames(session: Session, frames: Frames): Event[] {
  return session.events.map((event, index) => {
    const until = session.events[index + 1]?.at ?? Infinity;
    const frame = session.frames.filter((f) => f.at < until).at(-1) ?? session.frames[0];
    return frame ? { ...event, frame: frames.add(frame.data) } : event;
  });
}

async function record(page: DemoPage, out: string, origin: { pageUrl(f: string): string }): Promise<string> {
  const work = mkdtempSync(join(tmpdir(), `vedilo-demo-${page.fixture}-`));
  const run = join(work, page.fixture);
  const browser = await chromium.launch();
  try {
    const knowledge = loadKnowledge(join(ROOT, "kb"));
    const runKnowledge = loadRunKnowledge(join(ROOT, "kb"));
    const planned = await planView({ url: origin.pageUrl(page.fixture), out: run, browser, ...knowledge });
    if (!planned.ok || planned.proposal.discovery.kind !== "plan") throw new Error(`${page.fixture}: no plan`);
    const { proposal } = planned;
    const discovery = planned.proposal.discovery;
    const answers = join(work, "answers.json");
    writeFileSync(answers, JSON.stringify({ match: "yes", flows: discovery.plan.flows.map((f) => f.id), missing: [], goal: "" }));
    const approved = approve({ dir: run, answers, approvedBy: "demo", rules: knowledge.rules, limits: knowledge.limits });
    if (approved.kind !== "approved") throw new Error(`${page.fixture}: not approved`);
    const sessions: Session[] = [];
    const result = await runApproved({ dir: run, browser: watched(browser, sessions), ...runKnowledge });
    if (result.kind !== "ran") throw new Error(`${page.fixture}: ${result.reason}`);

    const dir = join(out, page.fixture);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    // The first session only checks that the approved targets still resolve; then one per flow that wasn't parked before it started.
    const played = sessions.slice(approved.approval.fingerprint.length > 0 ? 1 : 0);
    const started = approved.plan.flows.filter((f) => result.run.traces.some((t) => t.flowId === f.id));
    const { report } = result;
    const { confirmed, suspected } = report.summary;
    const stopped = report.testFailures[0]?.reason;
    if (confirmed !== page.expect.confirmed || suspected !== page.expect.suspected || stopped !== page.expect.stopped) {
      throw new Error(`${page.fixture}: found ${confirmed} confirmed and ${suspected} suspected${stopped ? `, stopped by ${stopped}` : ""}, and pages.json expects ${JSON.stringify(page.expect)}. Check the change, then the demo's words.`);
    }
    // Only what the page shows. The rule text, the model's cost and the plan stay out, so the folder can be shown to people.
    const strip = (finding: (typeof report.findings)[number]) => ({
      verdict: finding.verdict, severity: finding.severity, title: finding.title, criteria: finding.criteria, rule: { id: finding.rule.id, version: finding.rule.version }, flow: finding.flowId,
      element: finding.element && { role: finding.element.role, name: finding.element.name, text: finding.element.text },
      expected: finding.expected, observed: finding.observed, evidence: finding.evidence.map((e) => ({ kind: e.kind })),
    });
    const frames = new Frames();
    const flows = started.map((flow, index) => ({
      id: flow.id, scenario: flow.scenario, goal: flow.goal, status: result.run.flows.find((f) => f.flowId === flow.id)?.status,
      events: played[index] ? withFrames(played[index], frames) : [],
    }));
    const t0 = Math.min(...played.flatMap((s) => s.events.map((e) => e.at)));
    for (const flow of flows) for (const event of flow.events) event.at -= t0;
    // The report's own ledger: the line it prints, the five counts and each criterion's status, reason and where it was tested.
    const { ledger } = report;
    if (!ledger) throw new Error(`${page.fixture}: the report has no ledger`);
    const data = {
      format: "ally-ai.demo-run/v1", ...page, viewport: proposal.viewport, recordedAt: new Date().toISOString(),
      approval: { flows: approved.plan.flows.length },
      flows, summary: { confirmed, suspected, criteriaTested: report.summary.criteriaTested },
      findings: report.findings.map(strip),
      ledger: {
        summary: ledgerSummary(ledger), total: ledger.total, counts: ledger.counts,
        rows: ledger.rows.map(({ id, title, level, status, reason, testedIn }) => ({ id, title, level, status, reason, ...(testedIn ? { testedIn: testedIn.text } : {}) })),
      },
      testFailures: report.testFailures.map(({ reason, detail, flowId, stepId }) => ({ reason, detail, flowId, stepId })),
    };
    frames.write(join(dir, "frames.mp4"), work);
    writeFileSync(join(dir, "run.json"), `${JSON.stringify(data, null, 1)}\n`);
    return `${page.fixture}: ${report.stateMessage} (${flows.length} flows, ${flows.reduce((n, f) => n + f.events.length, 0)} inputs)`;
  } finally {
    await browser.close();
    rmSync(work, { recursive: true, force: true });
  }
}

/** benchmark.json, the numbers the page shows, from a scorecard `npm run bench -- score … --out` wrote over a full run of every state. */
function writeBenchmark(scorecard: string): void {
  const card = JSON.parse(readFileSync(scorecard, "utf8")) as {
    runIds: string[];
    defects: { runs: number; detectedRuns: number }[];
    suite: { confirmedPrecision: { num: number; den: number }; correctFixtureFalsePositives: { confirmed: number; suspected: number } };
  };
  const kinds = readdirSync(join(ROOT, "fixtures")).filter((name) => /^fx-\d+$/.test(name)).map((name) => (JSON.parse(readFileSync(join(ROOT, "fixtures", name, "expected.json"), "utf8")) as { kind: string }).kind);
  const { confirmedPrecision, correctFixtureFalsePositives } = card.suite;
  const numbers = {
    pages: kinds.length,
    correct: kinds.filter((kind) => kind === "correct").length,
    sizes: card.runIds.length,
    planted: card.defects.length,
    found: card.defects.filter((defect) => defect.runs > 0 && defect.detectedRuns === defect.runs).length,
    falseAlarms: correctFixtureFalsePositives.confirmed + correctFixtureFalsePositives.suspected,
    confirmed: confirmedPrecision.den,
    confirmedRight: confirmedPrecision.num,
  };
  writeFileSync(join(HERE, "benchmark.json"), `${JSON.stringify(numbers, null, 2)}\n`);
  console.log(`benchmark.json: ${numbers.found} of ${numbers.planted} planted problems found on ${numbers.pages} pages`);
}

/** What the page shows around the runs: the pages in order, the status of each criterion, how many rules ask a model, and the last benchmark. */
function writeIndex(out: string, pages: DemoPage[]): void {
  const { ledger, rules } = loadRunKnowledge(join(ROOT, "kb"));
  const recorded = pages.filter((page) => existsSync(join(out, page.fixture, "run.json")));
  const latest = recorded.map((page) => (JSON.parse(readFileSync(join(out, page.fixture, "run.json"), "utf8")) as { recordedAt: string }).recordedAt).sort().at(-1);
  const benchmark = join(HERE, "benchmark.json");
  const index = {
    format: "ally-ai.demo-index/v1",
    recordedOn: new Date(latest ?? Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
    pages: recorded.map(({ fixture, name }) => ({ fixture, name })),
    rules: { total: rules.ids().length, model: CHECKS.filter((check) => check.usesModel).length },
    criteria: ledger.statuses.map(({ criterion, status }) => ({ id: criterion.id, title: criterion.title, level: criterion.level, status })),
    ...(existsSync(benchmark) ? { benchmark: JSON.parse(readFileSync(benchmark, "utf8")) as unknown } : {}),
  };
  writeFileSync(join(out, "index.json"), `${JSON.stringify(index, null, 1)}\n`);
}

const { values } = parseArgs({ options: { only: { type: "string" }, out: { type: "string" }, scorecard: { type: "string" } } });
const { pages } = JSON.parse(readFileSync(join(HERE, "pages.json"), "utf8")) as { pages: DemoPage[] };
if (values.scorecard) writeBenchmark(resolve(values.scorecard));
const only = values.only?.split(",");
const chosen = only ? pages.filter((page) => only.includes(page.fixture)) : pages;
const out = resolve(values.out ?? join(HERE, "data"));
const server = await startFixtureServer(join(ROOT, "fixtures"));
try {
  const lines = await Promise.all(chosen.map((page) => record(page, out, server)));
  writeIndex(out, pages);
  console.log(lines.join("\n"));
} finally {
  await server.close();
}
