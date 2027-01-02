// Transcript cassettes (decision #275): whisper-cli's transcripts, recorded where it is installed and
// replayed where it isn't (CI), under packages/capture/speech-cassettes/<key>.json. A cassette is keyed
// by the sha-256 of the media file's bytes, with the recipe and the model, never by its URL, and keeps
// what the model cassettes may keep: the words scrubbed as the model cassettes' text is (scrubText),
// their times and the model's probability, and no byte of the audio. Record keeps the first
// transcript and never overwrites it; nobody edits one by hand. A changed recipe or model changes
// every key. The file is found by its name, which is the key, so the file doesn't repeat it: a line with
// "key" next to 64 hex characters is what agentd's pre-push hook refuses as a secret, and it would refuse
// every recorded transcript (decision 305-speech-cassette-no-key-line, format v2).

import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubText } from "./scrub.ts";
import type { HeardWord, Transcription } from "./speech-run.ts";

export const SPEECH_CASSETTE_FORMAT = "vedilo.speech-cassette/v2";
/** How the audio is turned into words: bump it when the caps, the ffmpeg or whisper-cli arguments, or the word reading change. */
export const SPEECH_RECIPE = "speech-recipe/1: ffmpeg 16 kHz mono s16le, first 60 s, volumedetect silence below -60 dB; whisper-cli -nt -nf -l auto -ojf";
/** The model the recipe expects in $WHISPER_MODEL, by file name. */
export const SPEECH_MODEL = "ggml-large-v3-turbo-q5_0.bin";
export const DEFAULT_SPEECH_CASSETTE_DIR = fileURLToPath(new URL("../speech-cassettes", import.meta.url));

export interface SpeechCassette extends Transcription {
  format: typeof SPEECH_CASSETTE_FORMAT;
  recipe: string;
  model: string;
}

const KEY = /^[0-9a-f]{64}$/;

/** The cassette key of a media file: a hash of the recipe, the model and the sha-256 of its bytes. */
export function speechKey(bytes: Uint8Array): string {
  const audio = createHash("sha256").update(bytes).digest("hex");
  return createHash("sha256").update(JSON.stringify({ format: SPEECH_CASSETTE_FORMAT, recipe: SPEECH_RECIPE, model: SPEECH_MODEL, audio })).digest("hex");
}

const isTime = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function validWord(word: unknown): word is HeardWord {
  const entry = word as Partial<HeardWord> | null;
  return !!entry && typeof entry.text === "string" && isTime(entry.startMs) && isTime(entry.endMs) && typeof entry.p === "number" && entry.p >= 0 && entry.p <= 1;
}

/** A transcription as it is kept: each word's text scrubbed, so what is recorded and what is replayed are the same. */
export function scrubTranscription(transcription: Transcription): Transcription {
  return { ...transcription, words: transcription.words.map((word) => ({ ...word, text: scrubText(word.text) })) };
}

export class SpeechCassetteStore {
  readonly dir: string;

  constructor(dir: string = DEFAULT_SPEECH_CASSETTE_DIR) {
    this.dir = dir;
  }

  path(key: string): string {
    if (!KEY.test(key)) throw new Error("a transcript cassette key is a sha-256 hex digest");
    return join(this.dir, `${key}.json`);
  }

  /** The recorded transcription, or null when there is none. The file is found by its name, the key, which `path` checks. A cassette that doesn't read is an error: it was written by this code and never edited. */
  read(key: string): Transcription | null {
    const file = this.path(key);
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, "utf8")) as Partial<SpeechCassette>;
    if (data.format !== SPEECH_CASSETTE_FORMAT || data.recipe !== SPEECH_RECIPE || data.model !== SPEECH_MODEL) throw new Error(`transcript cassette ${file}: wrong format, recipe or model`);
    if (!isTime(data.audioMs) || !(data.sourceMs === null || isTime(data.sourceMs)) || typeof data.silent !== "boolean" || !Array.isArray(data.words) || !data.words.every(validWord)) {
      throw new Error(`transcript cassette ${file}: a field is missing or malformed`);
    }
    return { audioMs: data.audioMs!, sourceMs: data.sourceMs ?? null, silent: data.silent, words: data.words };
  }

  /** Writes the cassette unless one exists, and returns false, leaving the file alone, when it does. `transcription` is scrubbed here. */
  writeFirst(key: string, transcription: Transcription): boolean {
    const file = this.path(key);
    const cassette: SpeechCassette = { format: SPEECH_CASSETTE_FORMAT, recipe: SPEECH_RECIPE, model: SPEECH_MODEL, ...scrubTranscription(transcription) };
    mkdirSync(dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(cassette, null, 2)}\n`);
    try {
      linkSync(temp, file);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
