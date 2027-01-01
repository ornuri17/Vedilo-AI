// The speech-check probe (decision #275): whether the audio of the view's media holds speech, for
// 1.2.1, 1.2.2 and 1.2.4. For each audio and video element of the top document, up to a small cap:
// - It is started by keyboard only: Tab to its own controls (native controls) or to a button named
//   "Play" near it (from the media facts), confirm focus is there, press Space. Nothing calls play()
//   from a script. Media already playing is watched as it is and not pressed. When it doesn't start,
//   the reason is named (not reached, refused by the autoplay policy, not started, a media error).
// - Once it plays, the file comes from what the browser already has: the media response it received
//   (Playwright's response.body()), or the page's own data: URL. No second request is made. The
//   bytes stay in memory, go to a temp folder only for ffmpeg (speech-run.ts), and never enter a
//   result, a piece of evidence or a log. Then Space pauses what the probe started.
// - The transcript comes from a transcript cassette keyed by the file's sha-256 when one is recorded,
//   else from whisper-cli when it is installed (speech-run.ts), else the element is not tested.
// Only the counts and times are stored. The transcript's text (scrubbed) is held in memory, for a
// check that compares it with captions or a transcript, until takeTranscript hands it over.

import type { Page, Request, Response } from "playwright";
import type { MediaElementFacts, SpeechElement, SpeechNotTestedReason, SpeechProbe } from "@vedilo/shared";
import { basename } from "node:path";
import { focusByKeyboard, focusedKey } from "./focus.ts";
import { readMediaAlternatives } from "./media.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { scrubTranscription, SPEECH_MODEL, SpeechCassetteStore, speechKey } from "./speech-cassettes.ts";
import { findSpeechTools, SPEECH_RUN_CAPS, transcribe, type SpeechRunCaps, type Transcription } from "./speech-run.ts";

/**
 * Where a transcript may come from:
 * - live (the default): a recorded one, else whisper-cli when it is installed;
 * - record: the same, and what whisper-cli makes is written as a cassette;
 * - replay: a recorded one only; no program is run (CI, which has no whisper-cli).
 */
export type SpeechMode = "live" | "record" | "replay";

/** The mode from VEDILO_SPEECH: unset or empty is live. */
export function speechModeFromEnv(env: NodeJS.ProcessEnv = process.env): SpeechMode {
  const value = env["VEDILO_SPEECH"] ?? "";
  if (value === "") return "live";
  if (value === "live" || value === "record" || value === "replay") return value;
  throw new Error(`VEDILO_SPEECH is ${JSON.stringify(value)}: it must be live, record or replay`);
}

/** The probe's caps (decision #275). */
export const MAX_SPEECH_ELEMENTS = 3;
/** A file over this isn't read: it is below Chromium's 10 MB buffer for one response body. */
export const MAX_SPEECH_BYTES = 8 * 1024 * 1024;
/** How long Space has to start the media. */
export const SPEECH_START_WAIT_MS = 3_000;
/** How long the media plays at least, and at most while the browser fetches the rest of the file. */
export const SPEECH_MIN_PLAY_MS = 1_000;
export const SPEECH_MAX_PLAY_MS = 8_000;
/** How long the response body is waited for once playing stops. */
export const SPEECH_BODY_WAIT_MS = 5_000;
/** A word is one the model is sure of at this mean token probability; speech is found at two such words. */
export const SPEECH_SURE_P = 0.5;
export const SPEECH_MIN_WORDS = 2;

export interface SpeechOptions {
  mode?: SpeechMode;
  cassettes?: SpeechCassetteStore;
  /** Where ffmpeg, whisper-cli and WHISPER_MODEL are looked up. Tests point PATH at fakes. */
  env?: NodeJS.ProcessEnv;
  caps?: Partial<SpeechRunCaps>;
  maxElements?: number;
  maxBytes?: number;
}

/** Whether a transcription holds speech, and its words and times, as the probe stores them. */
export function speechSummary(transcription: Transcription): Pick<SpeechElement, "transcribedMs" | "partial" | "speech" | "words" | "firstWordMs" | "lastWordMs"> {
  const partial = transcription.sourceMs !== null && transcription.sourceMs > transcription.audioMs + 250;
  const base = { transcribedMs: transcription.audioMs, ...(partial ? { partial: true as const } : {}) };
  if (transcription.silent || transcription.words.length === 0) return { ...base, speech: "none" };
  const sure = transcription.words.filter((word) => word.p >= SPEECH_SURE_P);
  if (sure.length < SPEECH_MIN_WORDS) return { ...base, speech: "unclear" };
  return { ...base, speech: "found", words: sure.length, firstWordMs: sure[0]!.startMs, lastWordMs: sure.at(-1)!.endMs };
}

/** The transcripts of the elements of the probes run so far, scrubbed, until a check takes them. */
const transcripts = new WeakMap<SpeechElement, string>();

/** The scrubbed transcript of an element the probe found speech in, once: it is dropped as it is handed over. */
export function takeTranscript(element: SpeechElement): string | undefined {
  const text = transcripts.get(element);
  transcripts.delete(element);
  return text;
}

interface MediaState {
  paused: boolean;
  time: number;
  duration: number | null;
  error: number;
}

/** The element's playback state. An expression, so no function source (and no __name of a loader) is sent. */
async function mediaState(page: Page, index: number): Promise<MediaState | null> {
  return page.evaluate(
    `(() => { const el = document.querySelectorAll("audio, video")[${index}]; if (!el) return null; return { paused: el.paused, time: el.currentTime, duration: Number.isFinite(el.duration) ? el.duration : null, error: el.error ? el.error.code : 0 }; })()`,
  ) as Promise<MediaState | null>;
}

async function currentSource(page: Page, index: number): Promise<string> {
  return (await page.evaluate(`(() => { const el = document.querySelectorAll("audio, video")[${index}]; return el ? el.currentSrc : ""; })()`)) as string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))]).finally(() => clearTimeout(timer));
}

/** The control Space is pressed on: the element itself with its own controls, or the first button near it whose name has the word "play". */
function controlFor(media: MediaElementFacts, tree: CapturedTree): SpeechElement["control"] | undefined {
  const nodes = tree.snapshot.nodes;
  if (media.controls && media.key !== undefined && nodes[media.key]?.states.focusable) return { key: media.key, kind: "own-controls" };
  for (const near of media.nearby) {
    const node = near.key === undefined ? undefined : nodes[near.key];
    if (node && node.role === "button" && !node.states.disabled && /\bplay\b/i.test(node.name) && !/\b(pause|stop)\b/i.test(node.name)) return { key: node.key, kind: "play-button" };
  }
  return undefined;
}

/** The size a response says the whole file has, and whether it holds the whole file; null size when it doesn't say. */
function wholeFile(response: Response): { whole: boolean; size: number | null } {
  const headers = response.headers();
  if (response.status() === 200) {
    const length = Number(headers["content-length"]);
    return { whole: true, size: Number.isInteger(length) && length >= 0 ? length : null };
  }
  if (response.status() === 206) {
    const range = /^bytes\s+(\d+)-(\d+)\/(\d+)$/.exec((headers["content-range"] ?? "").trim());
    if (!range) return { whole: false, size: null };
    const [start, end, total] = [Number(range[1]), Number(range[2]), Number(range[3])];
    return { whole: start === 0 && end === total - 1, size: total };
  }
  return { whole: false, size: null };
}

type Bytes = { ok: true; bytes: Buffer } | { ok: false; reason: SpeechNotTestedReason };

/** The bytes of a data: URL, or too-large before decoding one over the cap. */
function dataUrlBytes(url: string, maxBytes: number): Bytes {
  const comma = url.indexOf(",");
  if (comma < 0) return { ok: false, reason: "not-a-file" };
  const meta = url.slice(5, comma);
  const payload = url.slice(comma + 1);
  const base64 = /;base64$/i.test(meta);
  if ((base64 ? Math.floor((payload.length * 3) / 4) : payload.length) > maxBytes) return { ok: false, reason: "too-large" };
  const bytes = base64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "latin1");
  return bytes.length > maxBytes ? { ok: false, reason: "too-large" } : { ok: true, bytes };
}

/** The file the browser received for `url`: the newest media response that holds all of it, read within the wait. */
async function responseBytes(responses: Response[], url: string, maxBytes: number): Promise<Bytes> {
  const candidates = responses.filter((response) => response.url() === url).reverse();
  let tooLarge = false;
  for (const response of candidates) {
    const { whole, size } = wholeFile(response);
    if (!whole) continue;
    if (size !== null && size > maxBytes) {
      tooLarge = true;
      continue;
    }
    const body = await withTimeout(response.body(), SPEECH_BODY_WAIT_MS);
    if (!body || (size !== null && body.length !== size)) continue;
    if (body.length > maxBytes) {
      tooLarge = true;
      continue;
    }
    return { ok: true, bytes: body };
  }
  return { ok: false, reason: tooLarge ? "too-large" : "no-response" };
}

async function mediaResponses(page: Page, seen: Response[]): Promise<Response[]> {
  const recent = await page.requests().catch(() => [] as Request[]);
  const earlier = await Promise.all(recent.filter((request) => request.resourceType() === "media").map((request) => request.response().catch(() => null)));
  return [...new Set([...earlier.filter((response): response is Response => response !== null), ...seen])];
}

interface Played {
  element: SpeechElement;
  /** Set when it plays: the file can then be read. */
  played: boolean;
  /** Where in the media it played from, in seconds: 0 when it started again from the start (media that had ended). */
  from: number;
}

/** Starts one element by keyboard and lets it play while the browser fetches the file. Returns how it went. */
async function play(page: Page, media: MediaElementFacts, tree: CapturedTree, element: SpeechElement, watch: { refused: boolean }): Promise<Played> {
  const fail = (reason: SpeechNotTestedReason): Played => ({ element: { ...element, notTested: reason }, played: false, from: 0 });
  const before = await mediaState(page, media.index);
  if (!before) return fail("no-source");
  element.durationMs = before.duration === null ? null : Math.round(before.duration * 1000);
  const alreadyPlaying = !before.paused;
  const control = alreadyPlaying ? undefined : controlFor(media, tree);
  if (!alreadyPlaying) {
    if (!control) return fail("no-control");
    element.control = control;
    const attempt = await focusByKeyboard(page, control.key, tree);
    // Focus is confirmed on the control right before the key, so Space goes nowhere else.
    if (!attempt.reached || (await focusedKey(page, attempt.tree)) !== control.key) return fail("not-reached");
    watch.refused = false;
    await page.keyboard.press("Space");
  }
  const start = before.time;
  const started = Date.now();
  let state = before;
  let playing = alreadyPlaying;
  while (!playing && Date.now() - started < SPEECH_START_WAIT_MS) {
    await sleep(100);
    state = (await mediaState(page, media.index)) ?? state;
    if (state.error) return fail("media-error");
    if (watch.refused) return fail("autoplay-blocked");
    // It moved: on from where it was, or again from the start when it had ended.
    playing = !state.paused && Math.abs(state.time - start) > 0.01;
  }
  if (!playing) return fail(watch.refused ? "autoplay-blocked" : state.error ? "media-error" : "not-started");
  return { element, played: true, from: state.time < start ? 0 : start };
}

/** Lets the element play until the browser holds the whole file or the cap, then pauses what the probe started. */
async function playAndStop(page: Page, media: MediaElementFacts, element: SpeechElement, from: number, fetched: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < SPEECH_MAX_PLAY_MS) {
    await sleep(200);
    const state = await mediaState(page, media.index);
    const ended = !state || state.paused;
    if (ended || (Date.now() - started >= SPEECH_MIN_PLAY_MS && (await fetched()))) break;
  }
  const state = await mediaState(page, media.index);
  element.playedMs = state ? Math.max(0, Math.round((state.time - from) * 1000)) : 0;
  // Pause by keyboard what the probe started, once focus is confirmed still on the control.
  if (element.control && state && !state.paused) {
    const tree = await captureTree(page);
    if ((await focusedKey(page, tree)) === element.control.key) await page.keyboard.press("Space");
  }
}

/**
 * Plays and transcribes each audio and video element of the view, up to the cap. `tree` is the
 * view's tree. Transcripts are scrubbed and held for takeTranscript; the result holds none.
 */
export async function speechProbe(page: Page, tree: CapturedTree, options: SpeechOptions = {}): Promise<SpeechProbe> {
  const mode = options.mode ?? speechModeFromEnv();
  const env = options.env ?? process.env;
  const cassettes = options.cassettes ?? new SpeechCassetteStore();
  const caps = { ...SPEECH_RUN_CAPS, ...options.caps };
  const maxElements = options.maxElements ?? MAX_SPEECH_ELEMENTS;
  const maxBytes = options.maxBytes ?? MAX_SPEECH_BYTES;
  const facts = await readMediaAlternatives(page, tree);
  const elements: SpeechElement[] = [];
  if (facts.elements.length === 0) return { kind: "speech", elements, evidence: [] };

  const seen: Response[] = [];
  const onResponse = (response: Response) => {
    if (response.request().resourceType() === "media") seen.push(response);
  };
  const watch = { refused: false };
  const onError = (error: Error) => {
    if (error.name === "NotAllowedError" || /\bNotAllowedError\b/.test(error.message)) watch.refused = true;
  };
  page.on("response", onResponse);
  page.on("pageerror", onError);
  try {
    for (const [at, media] of facts.elements.entries()) {
      const element: SpeechElement = { tag: media.tag, index: media.index, ...(media.key === undefined ? {} : { key: media.key }), playedMs: 0, durationMs: null };
      const skip = (reason: SpeechNotTestedReason) => elements.push({ ...element, notTested: reason });
      if (at >= maxElements) skip("past-limit");
      else if (media.noSource) skip("no-source");
      else if (media.live || media.stream) skip("live");
      else if (media.hasAudio === false) skip("no-sound");
      else elements.push(await tryElement(page, media, element, { mode, env, cassettes, caps, maxBytes, seen, watch }));
    }
  } finally {
    page.off("response", onResponse);
    page.off("pageerror", onError);
  }
  return { kind: "speech", elements, evidence: [] };
}

interface Trying {
  mode: SpeechMode;
  env: NodeJS.ProcessEnv;
  cassettes: SpeechCassetteStore;
  caps: SpeechRunCaps;
  maxBytes: number;
  seen: Response[];
  watch: { refused: boolean };
}

async function tryElement(page: Page, media: MediaElementFacts, element: SpeechElement, trying: Trying): Promise<SpeechElement> {
  const source = await currentSource(page, media.index);
  // Only a file the browser fetched, or the page's own data: URL; a MediaSource or blob is built from pieces.
  if (!/^(https?:|data:)/i.test(source)) return { ...element, notTested: "not-a-file" };
  const current = await captureTree(page);
  const played = await play(page, media, current, element, trying.watch);
  if (!played.played) return played.element;
  const url = await currentSource(page, media.index);
  const fetched = async () => url.startsWith("data:") || (await mediaResponses(page, trying.seen)).some((response) => response.url() === url && wholeFile(response).whole);
  await playAndStop(page, media, played.element, played.from, fetched);

  const bytes: Bytes = url.startsWith("data:") ? dataUrlBytes(url, trying.maxBytes) : await responseBytes(await mediaResponses(page, trying.seen), url, trying.maxBytes);
  if (!bytes.ok) return { ...played.element, notTested: bytes.reason };
  const key = speechKey(bytes.bytes);
  let transcription = trying.cassettes.read(key);
  if (!transcription) {
    const tools = trying.mode === "replay" ? null : findSpeechTools(trying.env);
    if (!tools || basename(tools.model) !== SPEECH_MODEL) return { ...played.element, notTested: "no-recorded-transcript" };
    const outcome = await transcribe(bytes.bytes, tools, trying.caps, trying.env);
    if (!outcome.ok) return { ...played.element, notTested: outcome.reason };
    if (trying.mode === "record") trying.cassettes.writeFirst(key, outcome.transcription);
    transcription = scrubTranscription(outcome.transcription);
  }
  const done: SpeechElement = { ...played.element, ...speechSummary(transcription) };
  if (done.speech === "found") transcripts.set(done, transcription.words.map((word) => word.text).join(" "));
  return done;
}

/** The speech-check plan probe (risk read): plays and transcribes the view's media. The step's view is the page after; the probe's record is its evidence. */
export async function observeSpeech(page: Page, context: ObserveContext, options: SpeechOptions = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const probe = await speechProbe(page, await captureTree(page), options);
  if (probe.elements.length > 0) probe.evidence = [await context.evidence.putJson("tree_diff", `${prefix}-speech.json`, { elements: probe.elements })];
  const tree = await captureTree(page);
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), ...probe.evidence];
  const intent = probe.elements.length > 0 ? "play each audio and video element by keyboard and look for speech in its audio" : "look for audio and video elements";
  return { observation: stepObservation(context, stepId, intent, { after: tree.snapshot, probes: [probe], evidence }), tree };
}
