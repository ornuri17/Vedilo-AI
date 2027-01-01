// The media-frames probe (decision #285): still frames of each video element of the view, for the
// 1.2.x checks' model questions (decision #272). Or approved on Ally-AI#22 that frames may go to
// Claude for #76's checks only, as quoted data, and that they are not kept unless screenshots are on.
//
// For each video element of the top document, up to a small cap, the sampler (media-frames.ts) takes
// frames at the times of the speech that the speech-check probe of the same flow found in it, spread
// inside the span from its first word to its last, off its edges, so the captions question is asked
// while someone speaks; without a
// speech result it takes 0 and every 2 s. It sends no input: it pauses the element, seeks it and puts
// it back, so it is a read.
//
// What is stored is refs only: each frame's id, time, size and sha-256, the key its model answer is
// recorded under. The pictures are held in memory, in a WeakMap keyed by the stored element record,
// for the run's checks (heldMediaFrames), and go away with the observation. They are written only to
// an evidence store that keeps screenshots.

import { createHash } from "node:crypto";
import type { Page } from "playwright";
import type { MediaFrameRef, MediaFramesProbe, SampledVideo, SpeechElement } from "@vedilo/shared";
import { readMediaAlternatives } from "./media.ts";
import { MEDIA_FRAME_LIMITS, sampleMediaFrames, type MediaFrame, type MediaFramesOptions, type MediaFramesSample } from "./media-frames.ts";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";

/** Video elements sampled per view: one model call each, so a view costs at most this many of agentd's 40 calls per task. */
export const MAX_FRAME_ELEMENTS = 3;
/** The least gap between two sample times over speech, in ms. */
export const SPEECH_FRAME_GAP_MS = 500;

/** The frames of the probes run so far, in memory, by their stored element record. */
const held = new WeakMap<SampledVideo, MediaFrame[]>();

/** The pictures of a sampled element, while its record is alive: the run-scoped hand-off to the checks. Undefined when they aren't in memory (a result read back from a file). */
export function heldMediaFrames(element: SampledVideo): readonly MediaFrame[] | undefined {
  return held.get(element);
}

/** Holds frames for an element record, as the probe does. For tests that build records by hand. */
export function holdMediaFrames(element: SampledVideo, frames: MediaFrame[]): void {
  held.set(element, frames);
}

/** A frame's ref: what the result keeps and the model cassettes key on (the same fields as judgment's frameRef). */
export function mediaFrameRef(frame: MediaFrame): MediaFrameRef {
  const bytes = Buffer.from(frame.data, "base64");
  return { id: frame.id, timeSec: frame.timeSec, mediaType: frame.mediaType, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * The sample times over the speech found in an element, in seconds, to the millisecond: the span
 * from its first word's start to its last word's end is cut into equal parts, at most `max` and none
 * shorter than SPEECH_FRAME_GAP_MS (one part when the span is shorter), and a frame is taken in the
 * middle of each. So no frame sits on an edge of the speech, where the speech model's rough word
 * times make a caption least likely to be on screen, and frames are at least the gap apart.
 * Undefined when no speech was found.
 */
export function speechSampleTimes(element: Pick<SpeechElement, "speech" | "firstWordMs" | "lastWordMs">, max: number = MEDIA_FRAME_LIMITS.maxFramesPerCall): number[] | undefined {
  if (element.speech !== "found" || element.firstWordMs === undefined || element.lastWordMs === undefined) return undefined;
  const from = element.firstWordMs;
  const span = Math.max(0, element.lastWordMs - from);
  const count = Math.max(1, Math.min(max, Math.floor(span / SPEECH_FRAME_GAP_MS)));
  return Array.from({ length: count }, (_, index) => Math.round(from + ((index + 0.5) * span) / count) / 1000);
}

export interface MediaFramesProbeOptions {
  /** The speech-check results of the same flow, latest last: the sample times come from the one for each element. */
  speech?: SpeechElement[];
  maxElements?: number;
  /** Frames are written here only when it keeps screenshots. */
  evidence?: ObserveContext["evidence"];
  /** The start of each frame file's name in the evidence store. */
  name?: string;
  timeoutMs?: number;
}

/** The latest speech result for the element: by key, else by its place in the page. */
function speechFor(speech: SpeechElement[], element: { tag: string; index: number; key?: string }): SpeechElement | undefined {
  const matching = speech.filter((entry) => entry.tag === element.tag && (element.key !== undefined && entry.key !== undefined ? entry.key === element.key : entry.index === element.index));
  return matching.at(-1);
}

/**
 * Samples the `index`th media element of the top document as the media facts and the speech probe
 * count them (document.querySelectorAll, which stays out of shadow roots), so the element sampled
 * is the one whose facts, key and speech its record carries. A Playwright locator would pierce open
 * shadow roots and count a different list.
 */
async function sampleNth(page: Page, index: number, options: MediaFramesOptions): Promise<MediaFramesSample> {
  const found = await page.evaluateHandle(`document.querySelectorAll("audio, video")[${index}] ?? null`).catch(() => null);
  try {
    const element = found?.asElement();
    return element ? await sampleMediaFrames(element, options) : { frames: [], stop: "gone", dropped: 0, evidence: [] };
  } finally {
    await found?.dispose().catch(() => undefined);
  }
}

/** Samples the frames of each video element of the view, up to the cap. `tree` is the view's tree. */
export async function mediaFramesProbe(page: Page, tree: CapturedTree, options: MediaFramesProbeOptions = {}): Promise<MediaFramesProbe> {
  const maxElements = options.maxElements ?? MAX_FRAME_ELEMENTS;
  const facts = await readMediaAlternatives(page, tree);
  const elements: SampledVideo[] = [];
  const evidence: MediaFramesProbe["evidence"] = [];
  let sampled = 0;
  for (const media of facts.elements) {
    if (media.tag !== "video") continue;
    const base = { tag: "video" as const, index: media.index, ...(media.key === undefined ? {} : { key: media.key }), sound: media.hasAudio };
    const skip = (notSampled: NonNullable<SampledVideo["notSampled"]>) => elements.push({ ...base, times: "interval", frames: [], notSampled });
    if (sampled >= maxElements) skip("past-limit");
    else if (media.noSource) skip("no-source");
    else if (media.live || media.stream) skip("live");
    else {
      sampled += 1;
      const speech = speechFor(options.speech ?? [], media);
      const times = speech ? speechSampleTimes(speech) : undefined;
      const sample = await sampleNth(page, media.index, {
        ...(times ? { times } : {}),
        ...(options.evidence ? { evidence: options.evidence } : {}),
        name: `${options.name ?? "media"}-${media.index}`,
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      const element: SampledVideo = {
        ...base,
        times: times ? "speech" : "interval",
        ...(times ? { speechFromMs: speech!.firstWordMs!, speechToMs: speech!.lastWordMs! } : {}),
        frames: sample.frames.map(mediaFrameRef),
        stop: sample.stop,
        dropped: sample.dropped,
      };
      held.set(element, sample.frames);
      elements.push(element);
      evidence.push(...sample.evidence);
    }
  }
  return { kind: "media-frames", elements, evidence };
}

/**
 * The media-frames plan probe (risk read). `speech` is the flow's speech-check results so far. The
 * step's view is the page after; the probe's record, and the frames when screenshots are kept, are its evidence.
 */
export async function observeMediaFrames(page: Page, context: ObserveContext, options: Omit<MediaFramesProbeOptions, "evidence" | "name"> = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const prefix = `${context.flowId}-${stepId}`;
  const probe = await mediaFramesProbe(page, await captureTree(page), { ...options, evidence: context.evidence, name: prefix });
  if (probe.elements.length > 0) probe.evidence = [await context.evidence.putJson("tree_diff", `${prefix}-media-frames.json`, { elements: probe.elements }), ...probe.evidence];
  const tree = await captureTree(page);
  const evidence = [await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot), ...probe.evidence];
  const intent = probe.elements.length > 0 ? "take still frames of each video element" : "look for video elements";
  return { observation: stepObservation(context, stepId, intent, { after: tree.snapshot, probes: [probe], evidence }), tree };
}
