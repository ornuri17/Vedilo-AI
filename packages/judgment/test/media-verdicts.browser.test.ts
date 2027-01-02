// The 1.2.x checks over the speech and frame answers (decision #285) end to end, on pages built in
// the test: the real view-facts, speech-check (with fake ffmpeg and whisper-cli on PATH) and
// media-frames probes, then the checks with a fake provider. Nothing of the picture, the audio or
// the transcript is stored. Then every fixture page: no call and no new result where there is no
// media, and the media fixtures' results as the media checks give them. Rules are defined here.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, Page, Route } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { heldMediaFrames, MEDIA_LAUNCH_ARGS, MemoryEvidenceStore, observeMediaFrames, observeSpeech, observeViewFacts, SpeechCassetteStore, type ObserveContext } from "@vedilo/capture";
import type { Environment, Observation, Rule, SpeechElement } from "@vedilo/shared";
import { fixturePageIds, FIXTURES_DIR } from "../../shared/test/fixture-pages.ts";
import { toneWav } from "../../capture/test/helpers.ts";
import { fakeTools } from "../../capture/test/speech-fakes.ts";
import { CassetteStore, createModelPort, MEDIA_FRAMES_QUESTION_IDS, type Check, type ModelPort, type RunContext } from "../src/index.ts";
import { audioDescription, descriptionOrAlternative } from "../src/checks/media.ts";
import { audioDescriptionSeen, descriptionOrAlternativeSeen, MEDIA_VERDICT_CHECKS, speechCaptions, speechTranscript } from "../src/checks/media-verdicts.ts";
import { fakeProvider, LIMITS } from "./model/helpers.ts";
import { launch } from "./pages.ts";

const ORIGIN = "https://media-verdicts.test";
const ENVIRONMENT: Environment = { browser: "chromium", userAgent: "media-verdicts-test", viewport: { width: 1000, height: 700 }, locale: "en-US", timezone: "UTC", featureFlags: [] };
/** A 1 s video with a tone and a blue picture. */
const CLIP = readFileSync(fileURLToPath(new URL("../../capture/test/media/tone-and-picture.webm", import.meta.url)));
/** Speech inside the clip's second: "Welcome to the sign-up page". */
const WORDS: [string, number, number, number][] = [[" Welcome", 50, 200, 0.9], [" to", 210, 300, 0.9], [" the", 310, 400, 0.9], [" sign", 410, 600, 0.9], ["-", 600, 610, 0.4], ["up", 610, 700, 0.9], [" page", 710, 900, 0.9]];

const tools = fakeTools();
const cassetteDir = mkdtempSync(join(tmpdir(), "vedilo-media-verdicts-speech-"));
let browser: Browser;
beforeAll(async () => {
  browser = await launch({ args: [...MEDIA_LAUNCH_ARGS] });
  tools.set({ tokens: WORDS, maxVolumeDb: -8, audioMs: 1000, sourceMs: 1000 });
});
afterAll(async () => {
  await browser?.close();
  tools.remove();
  rmSync(cassetteDir, { recursive: true, force: true });
});

const rule = (check: Check, wcag: string[], confirmed: boolean): Rule => ({
  id: check.ruleId, version: check.ruleVersion, wcag, appliesWhen: ["test rule"], preconditions: [],
  requiredEvidence: { ...(confirmed ? { confirmed_failure: ["speech and nothing for it"] } : {}), suspected_failure: ["no alternative seen"], pass: ["met"] },
  acceptedImplementations: [], notThisRule: [], inconclusiveWhen: ["untested"], limitations: ["test rule"], minEvidenceStrength: "dom",
});
const RULES = new Map<Check, Rule>([
  [speechCaptions, rule(speechCaptions, ["1.2.2"], true)],
  [speechTranscript, rule(speechTranscript, ["1.2.1"], true)],
  [descriptionOrAlternativeSeen, rule(descriptionOrAlternativeSeen, ["1.2.3", "1.2.5"], false)],
  [audioDescriptionSeen, rule(audioDescriptionSeen, ["1.2.5"], false)],
  [descriptionOrAlternative, rule(descriptionOrAlternative, ["1.2.3", "1.2.5"], false)],
  [audioDescription, rule(audioDescription, ["1.2.5"], false)],
]);

const { captions, shown } = MEDIA_FRAMES_QUESTION_IDS;
const answer = (captionsVerdict: string, shownVerdict = "meets") => ({ answers: [{ id: captions, verdict: captionsVerdict, reason: "r" }, { id: shown, verdict: shownVerdict, reason: "r" }] });
/** A recording port over a fake provider, counting its calls. */
function model(...answers: unknown[]): { context: RunContext; calls: () => number } {
  const provider = fakeProvider(answers);
  const port = createModelPort({ mode: "record", limits: LIMITS, provider, cassettes: new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-media-verdicts-"))) });
  return { context: { model: () => port }, calls: () => provider.prompts.length };
}
/** A replay port with no cassette, as in CI on a page nobody recorded, counting the questions asked. */
function replay(): { context: RunContext; asked: () => number } {
  const port = createModelPort({ mode: "replay", limits: LIMITS, cassettes: new CassetteStore(mkdtempSync(join(tmpdir(), "vedilo-media-verdicts-replay-"))) });
  let asked = 0;
  const counting: ModelPort = { ...port, ask: (request) => ((asked += 1), port.ask(request)) };
  return { context: { model: () => counting }, asked: () => asked };
}

interface Run {
  observations: Observation[];
  evidence: MemoryEvidenceStore;
}

/** The three steps on one page: view facts, speech-check (fake programs, `mode`), media-frames with the speech found. */
async function steps(page: Page, id: string, mode: "live" | "replay" = "live"): Promise<Run> {
  // Screenshots off, as audit(page) runs unless they are asked for: frames stay in memory.
  const evidence = Object.assign(new MemoryEvidenceStore(`run_${id}`), { accepts: (kind: string) => kind !== "screenshot" });
  const context: ObserveContext = { runId: `run_${id}`, flowId: "f", scenario: "initial-state", evidence, environment: ENVIRONMENT, steps: 0 };
  const facts = (await observeViewFacts(page, context, { resampleMs: 100 })).observation;
  const speech = (await observeSpeech(page, context, { mode, env: tools.env, cassettes: new SpeechCassetteStore(join(cassetteDir, mode)) })).observation;
  const spoken = speech.browser.probes.flatMap((probe) => (probe.kind === "speech" ? probe.elements : [] as SpeechElement[]));
  const frames = (await observeMediaFrames(page, context, { speech: spoken })).observation;
  return { observations: [facts, speech, frames], evidence };
}

/** Answers with the byte range asked for, as a server the browser can seek in. */
function serveRanged(route: Route, body: Buffer, contentType: string): Promise<void> {
  const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers()["range"] ?? "");
  if (!range) return route.fulfill({ status: 200, contentType, headers: { "accept-ranges": "bytes" }, body });
  const first = Number(range[1]);
  const last = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
  return route.fulfill({ status: 206, contentType, headers: { "accept-ranges": "bytes", "content-range": `bytes ${first}-${last}/${body.length}` }, body: body.subarray(first, last + 1) });
}

async function runOn(body: string): Promise<Run> {
  const context = await browser.newContext({ viewport: ENVIRONMENT.viewport });
  const page = await context.newPage();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clips</title></head><body><main>${body}</main></body></html>`;
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/clip.webm") return serveRanged(route, CLIP, "video/webm");
    if (path === "/talk.wav") return route.fulfill({ status: 200, contentType: "audio/wav", body: toneWav(1) });
    if (path.endsWith(".vtt")) return route.fulfill({ status: 200, contentType: "text/vtt", body: "WEBVTT\n\n00:00.000 --> 00:01.000\nWelcome to the sign-up page\n" });
    return route.fulfill({ status: 200, contentType: "text/html", body: html });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "domcontentloaded" });
  try {
    await page.waitForFunction(() => Array.from(document.querySelectorAll("audio, video")).every((media) => (media as HTMLMediaElement).readyState >= 2), undefined, { timeout: 15_000 });
    return await steps(page, "built");
  } finally {
    await context.close();
  }
}

const verdictsOf = (check: Check, observations: Observation[], context?: RunContext) => check.run(observations, RULES.get(check)!, context).map((found) => found.verdict);
const VIDEO = `<video controls preload="auto" src="/clip.webm"></video>`;

describe("1.2.2 end to end", () => {
  it("confirms a video with speech, no track and no captions in its frames, asking once; and never confirms one with captions in the picture", async () => {
    const { observations } = await runOn(`<figure>${VIDEO}</figure>`);
    const frames = observations[2]!.browser.probes[0];
    expect(frames).toMatchObject({ kind: "media-frames", elements: [{ times: "speech", stop: "done", frames: [{ timeSec: 0.475 }] }] });
    const none = model(answer("does_not_meet"));
    const [found] = speechCaptions.run(observations, RULES.get(speechCaptions)!, none.context);
    expect(found).toMatchObject({ verdict: "confirmed_failure", observed: expect.stringMatching(/^for the part played, 0\.0 s to 1\.0 s of its audio, .* in 1 frame\(s\) sampled over that speech \(at 0\.475 s\)$/) });
    expect(none.calls()).toBe(1);
    expect(verdictsOf(speechCaptions, observations, model(answer("meets")).context)).toEqual(["inconclusive"]);
    expect(verdictsOf(speechCaptions, observations, replay().context)).toEqual(["inconclusive"]);
  });

  it("gives no confirmed result for a caption track, a captions button near it, or a result read back from a file", async () => {
    const tracked = await runOn(`<figure><video controls preload="auto" src="/clip.webm"><track kind="captions" srclang="en" src="/c.vtt" default></video></figure>`);
    expect(verdictsOf(speechCaptions, tracked.observations, model(answer("does_not_meet")).context)).toEqual([]);
    const button = await runOn(`<figure>${VIDEO}<button type="button">Captions</button></figure>`);
    expect(verdictsOf(speechCaptions, button.observations, model(answer("does_not_meet")).context)).toEqual(["inconclusive"]);
    const plain = await runOn(`<figure>${VIDEO}</figure>`);
    const readBack = JSON.parse(JSON.stringify(plain.observations)) as Observation[];
    const port = model(answer("does_not_meet"));
    expect(speechCaptions.run(readBack, RULES.get(speechCaptions)!, port.context)).toMatchObject([{ verdict: "inconclusive", observed: expect.stringContaining("its transcript isn't in memory (the run's result was read back)") }]);
    expect(port.calls()).toBe(0);
  });

  it("stores no picture, no media URL and no transcript word, in the observations or the evidence", async () => {
    const { observations, evidence } = await runOn(`<figure>${VIDEO}</figure>`);
    const results = speechCaptions.run(observations, RULES.get(speechCaptions)!, model(answer("does_not_meet")).context);
    const held = observations.flatMap((observation) => observation.browser.probes.flatMap((probe) => (probe.kind === "media-frames" ? probe.elements.flatMap((element) => heldMediaFrames(element) ?? []) : [])));
    expect(held.length).toBeGreaterThan(0);
    const stored = [JSON.stringify(observations), JSON.stringify(results.map(({ observed, assumptions, evidence: refs }) => ({ observed, assumptions, refs }))), ...[...evidence.items.values()].map((item) => (typeof item === "string" ? item : Buffer.from(item).toString("latin1")))].join("\n");
    for (const word of ["Welcome", "sign-up", "clip.webm"]) expect(stored).not.toContain(word);
    for (const frame of held) expect(stored).not.toContain(frame.data.slice(0, 64));
    expect([...evidence.items.keys()].filter((ref) => ref.includes("/screenshot/"))).toEqual([]);
  });
});

describe("1.2.1 end to end", () => {
  it("confirms audio with speech and nothing for it, and is inconclusive for a transcript anywhere on the page", async () => {
    const audio = `<section><h2>Episode 1</h2><audio controls preload="auto" src="/talk.wav"></audio></section>`;
    expect(verdictsOf(speechTranscript, (await runOn(`${audio}<p>More episodes soon.</p>`)).observations)).toEqual(["confirmed_failure"]);
    expect(verdictsOf(speechTranscript, (await runOn(`${audio}<footer><a href="/t">Transcripts</a></footer>`)).observations)).toEqual(["inconclusive"]);
    expect(verdictsOf(speechTranscript, (await runOn(`${audio}<div><p>Welcome to the sign-up page, where you make an account.</p></div>`)).observations)).toEqual(["inconclusive"]);
  });

  it("is inconclusive for a transcript the page hides until a control anywhere is used, whatever the control's label", async () => {
    const audio = `<section><h2>Episode 1</h2><audio controls preload="auto" src="/talk.wav"></audio></section>`;
    const hidden = [
      `<footer><details><summary>Read it</summary><p>Welcome to the sign-up page</p></details></footer>`,
      `<footer><div role="tablist"><button role="tab" aria-selected="true">Listen</button><button role="tab" aria-selected="false">Words</button></div><div role="tabpanel">Player notes</div><div role="tabpanel" hidden>Welcome to the sign-up page</div></footer>`,
      `<footer><button type="button" aria-expanded="false" aria-controls="w">More</button><div id="w" hidden>Welcome to the sign-up page</div></footer>`,
    ];
    for (const body of hidden) expect({ body, verdicts: verdictsOf(speechTranscript, (await runOn(`${audio}${body}`)).observations) }).toEqual({ body, verdicts: ["inconclusive"] });
    // An open disclosure hides nothing: its text is in the tree, and here it isn't the speech.
    expect(verdictsOf(speechTranscript, (await runOn(`${audio}<footer><details open><summary>Notes</summary><p>More episodes soon.</p></details></footer>`)).observations)).toEqual(["confirmed_failure"]);
  });
});

describe("1.2.3 and 1.2.5 end to end", () => {
  it("adds the shown-never-said flag and keeps the media checks' verdicts", async () => {
    const { observations } = await runOn(`<figure>${VIDEO}</figure>`);
    const { context } = model(answer("does_not_meet", "does_not_meet"));
    const flagged = descriptionOrAlternativeSeen.run(observations, RULES.get(descriptionOrAlternativeSeen)!, context);
    const plain = descriptionOrAlternative.run(observations, RULES.get(descriptionOrAlternative)!);
    expect(flagged.map((found) => found.verdict)).toEqual(plain.map((found) => found.verdict));
    expect(flagged.map((found) => found.verdict)).toEqual(["suspected_failure"]);
    expect(flagged[0]!.assumptions).toContainEqual(expect.stringContaining("only the picture gives"));
  });
});

describe("every fixture page", () => {
  const MEDIA_FIXTURES = ["fx-49", "fx-50", "fx-51", "fx-52", "fx-72", "fx-77", "fx-86"];

  it("asks nothing and gives no new result where there is no media, and the media checks' results on the media fixtures", { timeout: 600_000 }, async () => {
    const outcomes: { id: string; media: boolean; asked: number; results: string[]; base: string[]; error?: string }[] = [];
    for (const id of fixturePageIds()) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US", timezoneId: "UTC" });
      const page = await context.newPage();
      const html = readFileSync(join(FIXTURES_DIR, id, "index.html"));
      await context.route("**/*", (route) => (route.request().url() === `http://fixtures.test/${id}/index.html` ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }) : route.abort()));
      try {
        await page.goto(`http://fixtures.test/${id}/index.html`);
        const media = await page.evaluate(() => document.querySelectorAll("audio, video").length > 0);
        // CI's modes: no recorded transcript or answer for these pages.
        const { observations } = await steps(page, id.replace("-", "_"), "replay");
        const port = replay();
        const results = MEDIA_VERDICT_CHECKS.flatMap((check) => check.run(observations, RULES.get(check)!, port.context).map((found) => `${found.ruleId} ${found.verdict}`));
        const base = [descriptionOrAlternative, audioDescription].flatMap((check) => check.run(observations, RULES.get(check)!).map((found) => `${found.ruleId} ${found.verdict}`));
        outcomes.push({ id, media, asked: port.asked(), results, base });
      } catch (error) {
        outcomes.push({ id, media: false, asked: -1, results: [], base: [], error: (error as Error).message });
      } finally {
        await context.close();
      }
    }
    expect(outcomes.filter((outcome) => outcome.error)).toEqual([]);
    expect(outcomes.filter((outcome) => outcome.media).map((outcome) => outcome.id)).toEqual(MEDIA_FIXTURES);
    expect(outcomes.filter((outcome) => !outcome.media && (outcome.asked > 0 || outcome.results.length > 0))).toEqual([]);
    // With no transcript in this test's own empty store, no speech is found: the speech checks say nothing, and the flagged checks give the media checks' results.
    for (const outcome of outcomes.filter((entry) => entry.media)) expect({ id: outcome.id, results: outcome.results }).toEqual({ id: outcome.id, results: outcome.base });
  });
});
