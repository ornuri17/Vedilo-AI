// The view-facts probe (decision #93): one read-only look at the top document for what the
// accessibility snapshot doesn't hold: the title, the language on <html>, each audio and video
// element's playback state and the in-page links. It sends no input and changes nothing on the page.
// When media is playing with sound it reads again after 3 s, so judgment can tell whether the sound
// lasts more than 3 s. Media sources are never read; the title and link texts are scrubbed. The
// colours of text and controls (decision #94) are read by colors.ts, and the labels and sizing of
// the interactive nodes (decision #95) by controls.ts. What may stand for each media element's content,
// and the page's meta refresh (decision #172), are read by media.ts and refresh.ts: the media only on a
// page that has some, and the refresh contents in the same evaluate as the title, parsed in Node so
// no URL is kept. The wave 2 groups (decision #190) are read by images.ts, languages.ts,
// link-context.ts, link-cues.ts and listeners.ts; a group whose reader gives nothing is left out.

import type { Page } from "playwright";
import type { MediaFacts, PageFacts, ViewFacts } from "@ally-ai/shared";
import { nextStepId, stepObservation, type ObserveContext, type Observed } from "./observe.ts";
import { scrubText } from "./scrub.ts";
import { readColors } from "./colors.ts";
import { readControls } from "./controls.ts";
import { readImages } from "./images.ts";
import { readLanguages } from "./languages.ts";
import { readLinkContext } from "./link-context.ts";
import { readLinkCues } from "./link-cues.ts";
import { readListeners } from "./listeners.ts";
import { readMediaAlternatives } from "./media.ts";
import { refreshFacts } from "./refresh.ts";
import { captureTree, type CapturedTree } from "./snapshot.ts";
import { readingStream } from "./walker.ts";

/** How long sound must last before 1.4.2 applies, and so how long the probe waits to read again. */
export const AUDIO_RESAMPLE_MS = 3000;
const MAX_SKIP_LINKS = 20;
const MAX_TEXT = 80;

type MediaState = NonNullable<MediaFacts["later"]>;

/**
 * Runs in the page: the state of each audio and video element at `indexes` (its place among them in
 * document order), or of all of them when `indexes` is null. Never its source. Both reads use it.
 */
function readMedia(indexes: number[] | null): (Omit<MediaFacts, "later"> | null)[] {
  const all = Array.from(document.querySelectorAll("audio, video")) as HTMLMediaElement[];
  return (indexes ?? all.map((_, index) => index)).map((index) => {
    const el = all[index];
    if (!el) return null;
    return {
      tag: el.tagName.toLowerCase() as "audio" | "video",
      autoplay: el.autoplay,
      paused: el.paused,
      muted: el.muted,
      volume: el.volume,
      loop: el.loop,
      duration: Number.isFinite(el.duration) ? el.duration : null,
      stream: el.duration === Infinity,
      controls: el.controls,
      currentTime: el.currentTime,
      ended: el.ended,
      readyState: el.readyState,
      played: Array.from({ length: el.played.length }, (_, range) => el.played.end(range) - el.played.start(range)).reduce((sum, seconds) => sum + seconds, 0),
    };
  });
}

const audible = (media: { paused: boolean; muted: boolean; volume: number; ended: boolean }) => !media.paused && !media.ended && !media.muted && media.volume > 0;

/**
 * Reads the view facts. `resampleMs` is the wait before the second read of media playing with sound.
 * `tree` is the view's tree, which the colours and controls are keyed by; it is captured once when not given.
 */
export async function readViewFacts(page: Page, { resampleMs = AUDIO_RESAMPLE_MS, tree }: { resampleMs?: number; tree?: CapturedTree } = {}): Promise<ViewFacts> {
  const captured = tree ?? (await captureTree(page));
  const colors = await readColors(page, captured);
  const controls = await readControls(page, captured);
  const raw = await page.evaluate(
    ({ maxLinks }) => {
      const root = document.documentElement;
      const links = Array.from(document.querySelectorAll("a[href]"));
      const skipLinks = links
        .map((link, linkIndex) => ({ link, linkIndex, href: link.getAttribute("href") ?? "" }))
        .filter(({ href }) => href.startsWith("#"))
        .slice(0, maxLinks)
        .map(({ link, linkIndex, href }) => {
          let fragment = href.slice(1);
          try {
            fragment = decodeURIComponent(fragment);
          } catch {
            // A malformed escape: look the fragment up as written.
          }
          const targetExists = fragment !== "" && (document.getElementById(fragment) !== null || document.getElementsByName(fragment).length > 0);
          return { text: (link.textContent ?? "").replace(/\s+/g, " ").trim(), fragment, targetExists, linkIndex };
        });
      return {
        title: document.title.replace(/\s+/g, " ").trim(),
        hasTitleElement: document.querySelector("title") !== null,
        lang: root.getAttribute("lang"),
        xmlLang: root.getAttribute("xml:lang"),
        skipLinks,
        linkCount: links.length,
        // In memory only: refreshFacts keeps the delay, the kind and whether the origin is the same.
        // Chromium matches http-equiv to "refresh" in ASCII case only, untrimmed: it ignores " refresh ".
        refresh: {
          contents: Array.from(document.querySelectorAll("meta[http-equiv]"))
            .filter((meta) => (meta.getAttribute("http-equiv") ?? "").replace(/[A-Z]/g, (letter) => letter.toLowerCase()) === "refresh")
            .map((meta) => meta.getAttribute("content") ?? ""),
          pageUrl: location.href,
          baseUrl: document.baseURI,
        },
      };
    },
    { maxLinks: MAX_SKIP_LINKS },
  );

  const media = (await page.evaluate(readMedia, null)).filter((entry): entry is MediaFacts => entry !== null);
  const playing = media.flatMap((entry, index) => (audible(entry) ? [index] : []));
  if (playing.length > 0) {
    // A measurement wait, not input: the page plays on its own while the probe waits.
    await page.waitForTimeout(resampleMs);
    const later = await page.evaluate(readMedia, playing);
    playing.forEach((index, at) => {
      const state = later[at];
      if (state) media[index]!.later = { paused: state.paused, muted: state.muted, volume: state.volume, currentTime: state.currentTime, ended: state.ended, played: state.played } satisfies MediaState;
    });
  }

  const pageFacts: PageFacts = {
    title: scrubText(raw.title),
    hasTitleElement: raw.hasTitleElement,
    lang: raw.lang === null ? null : scrubText(raw.lang.slice(0, MAX_TEXT)),
    xmlLang: raw.xmlLang === null ? null : scrubText(raw.xmlLang.slice(0, MAX_TEXT)),
    media,
    skipLinks: raw.skipLinks.map((link) => ({ ...link, text: scrubText(link.text.slice(0, MAX_TEXT)), fragment: scrubText(link.fragment.slice(0, MAX_TEXT)) })),
    linkCount: raw.linkCount,
  };
  const mediaAlternatives = media.length > 0 ? await readMediaAlternatives(page, captured) : { elements: [], elementsNotRead: 0 };
  const refresh = refreshFacts(raw.refresh.contents, raw.refresh.pageUrl, raw.refresh.baseUrl);
  const wave2 = {
    images: await readImages(page, captured),
    languages: await readLanguages(page, captured),
    linkContext: await readLinkContext(page, captured),
    linkCues: await readLinkCues(page, captured),
    listeners: await readListeners(page, captured),
  };
  return { page: pageFacts, colors, controls, media: mediaAlternatives, refresh, ...presentOnly(wave2) };
}

/** The groups that were read: an absent key, never one set to undefined, so facts read before a reader was built stay the same. */
function presentOnly<T extends object>(groups: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(groups).filter(([, group]) => group !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** The view-facts plan probe: the view as it is (snapshot and reading stream) with its facts. Sends no input. */
export async function observeViewFacts(page: Page, context: ObserveContext, options: { resampleMs?: number } = {}): Promise<Observed> {
  const stepId = nextStepId(context);
  const tree = await captureTree(page);
  const facts = await readViewFacts(page, { ...options, tree });
  const reading = readingStream(tree.snapshot);
  const prefix = `${context.flowId}-${stepId}`;
  const evidence = [
    await context.evidence.putSnapshot(`${prefix}-after.json`, tree.snapshot),
    await context.evidence.putJson("reading_stream", `${prefix}-reading.json`, reading),
  ];
  const browser = { after: tree.snapshot, reading, probes: [], evidence, facts };
  return { observation: stepObservation(context, stepId, "read the page's title, language, media and their alternatives, refresh, in-page links, colours and controls", browser), tree };
}
