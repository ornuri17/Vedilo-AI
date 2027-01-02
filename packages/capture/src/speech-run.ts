// The second file that may import child_process (decision #275; the first is the model provider in
// judgment/src/model/cli-provider.ts). It runs two local programs on a media file the browser already
// received, each on its own, by execFile with no shell, a timeout and an output cap: ffmpeg turns the
// file into 16 kHz mono audio and measures its loudness, and whisper-cli transcribes it with the model
// in $WHISPER_MODEL. Neither is linked into Vedilo. The bytes are written to a temp folder of their
// own, which is removed before this returns, and never reach a result or a log: a failure says which
// program failed and how, never what it printed, which can hold the file's own tags.

import { execFile } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

/** The programs and the model file, as absolute paths. */
export interface SpeechTools {
  ffmpeg: string;
  whisper: string;
  model: string;
}

/** The caps of one transcription (decision #275). */
export interface SpeechRunCaps {
  /** Audio past this is not transcribed: ffmpeg cuts the file there. */
  maxSeconds: number;
  ffmpegTimeoutMs: number;
  whisperTimeoutMs: number;
}

export const SPEECH_RUN_CAPS: SpeechRunCaps = { maxSeconds: 60, ffmpegTimeoutMs: 30_000, whisperTimeoutMs: 300_000 };

/** Audio whose loudest sample is below this is silent, and whisper-cli isn't run on it (it makes words up in silence). */
export const SILENCE_DB = -60;

/** The containers ffmpeg may read. No playlist or concat format, so a file can't point ffmpeg at another file or a URL. */
const FORMATS = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,mp3,aac,flac";

/** One word whisper-cli heard: its text (scrubbed before it is kept), when it starts and ends in ms, and the model's mean token probability. */
export interface HeardWord {
  text: string;
  startMs: number;
  endMs: number;
  p: number;
}

/** What a transcription gives: the length of the audio transcribed and of the source, whether it was silent, and the words. */
export interface Transcription {
  audioMs: number;
  /** The source's length as ffmpeg read it, null when it didn't say. */
  sourceMs: number | null;
  silent: boolean;
  words: HeardWord[];
}

export type TranscribeOutcome = { ok: true; transcription: Transcription } | { ok: false; reason: "not-decoded" | "transcriber-failed"; detail: string };

/** The executable `name` on the PATH of `env`, or null. */
export function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // not here
    }
  }
  return null;
}

/** ffmpeg, whisper-cli and the model file, when all three are there; null otherwise. */
export function findSpeechTools(env: NodeJS.ProcessEnv): SpeechTools | null {
  const ffmpeg = onPath("ffmpeg", env);
  const whisper = onPath("whisper-cli", env);
  const model = env["WHISPER_MODEL"] ?? "";
  if (!ffmpeg || !whisper || !isAbsolute(model)) return null;
  try {
    if (!statSync(model).isFile()) return null;
  } catch {
    return null;
  }
  return { ffmpeg, whisper, model };
}

export function ffmpegArgs(input: string, output: string, maxSeconds: number): string[] {
  return [
    "-nostdin", "-hide_banner", "-nostats", "-loglevel", "info",
    "-protocol_whitelist", "file", "-format_whitelist", FORMATS,
    "-i", `file:${input}`,
    "-t", String(maxSeconds), "-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1",
    "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-af", "volumedetect",
    "-f", "wav", "-y", `file:${output}`,
  ];
}

/** Greedy decoding with no temperature fallback, so the same audio gives the same words. */
export function whisperArgs(model: string, audio: string, outputPrefix: string): string[] {
  return ["-m", model, "-f", audio, "-nt", "-np", "-nf", "-l", "auto", "-ojf", "-of", outputPrefix];
}

/** The loudest sample in dB from ffmpeg's volumedetect, or null when it printed none. */
export function maxVolumeDb(stderr: string): number | null {
  const match = /max_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/.exec(stderr);
  if (!match) return null;
  return match[1]!.endsWith("inf") ? -Infinity : Number(match[1]);
}

/** The input's length from ffmpeg's "Duration: 00:01:02.50", or null. */
export function sourceDurationMs(stderr: string): number | null {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (!match) return null;
  return Math.round(((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000);
}

/** The length of a PCM WAV file in ms, from its fmt and data chunks; null when it isn't one. */
export function wavDurationMs(wav: Buffer): number | null {
  if (wav.length < 12 || wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") return null;
  let bytesPerSecond = 0;
  for (let at = 12; at + 8 <= wav.length; ) {
    const id = wav.toString("latin1", at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (id === "fmt " && at + 16 <= wav.length) bytesPerSecond = wav.readUInt32LE(at + 16);
    if (id === "data") {
      if (bytesPerSecond <= 0) return null;
      // ffmpeg can leave the size at its maximum when it can't seek back; the rest of the file is then the data.
      const bytes = Math.min(size, wav.length - at - 8);
      return Math.round((bytes / bytesPerSecond) * 1000);
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

const SPECIAL_TOKEN = /^\[_[^\]]*\]$/;
const HAS_WORD = /[\p{L}\p{N}]/u;

interface WhisperToken {
  text?: unknown;
  offsets?: { from?: unknown; to?: unknown };
  p?: unknown;
}

/**
 * The words of whisper-cli's full JSON output (-ojf). A token that starts with a space starts a word,
 * and one that doesn't joins the word before it; special tokens ([_BEG_], [_TT_..], [_EOT_]) are left
 * out, and so are words with no letter or digit (punctuation alone).
 */
export function wordsOf(json: unknown): HeardWord[] {
  const segments = (json as { transcription?: { tokens?: WhisperToken[] }[] } | null)?.transcription;
  if (!Array.isArray(segments)) throw new Error("whisper-cli's JSON has no transcription");
  const words: { text: string; startMs: number; endMs: number; ps: number[] }[] = [];
  let current: (typeof words)[number] | null = null;
  for (const segment of segments) {
    for (const token of segment.tokens ?? []) {
      const text = typeof token.text === "string" ? token.text : "";
      const from = Number(token.offsets?.from);
      const to = Number(token.offsets?.to);
      const p = Number(token.p);
      if (text === "" || SPECIAL_TOKEN.test(text.trim()) || !Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(p)) continue;
      if (current === null || /^\s/.test(text)) {
        current = { text: text.trim(), startMs: from, endMs: to, ps: [p] };
        words.push(current);
      } else {
        current.text += text;
        current.endMs = to;
        current.ps.push(p);
      }
    }
    // A segment ends the word it was in.
    current = null;
  }
  return words
    .filter((word) => HAS_WORD.test(word.text))
    .map((word) => ({ text: word.text, startMs: word.startMs, endMs: word.endMs, p: Math.round((word.ps.reduce((sum, p) => sum + p, 0) / word.ps.length) * 1000) / 1000 }));
}

interface RunOutput {
  ok: boolean;
  stderr: string;
  /** How it failed, in words that hold nothing the program printed. */
  failure?: string;
}

function run(program: string, args: string[], cwd: string, timeoutMs: number, env: NodeJS.ProcessEnv): Promise<RunOutput> {
  return new Promise((resolve) => {
    execFile(program, args, { cwd, timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8", windowsHide: true, env }, (error, _stdout, stderr) => {
      if (!error) return resolve({ ok: true, stderr });
      const failure = error.killed || error.signal === "SIGKILL" ? `ran out of its ${timeoutMs} ms` : typeof error.code === "number" ? `exited with status ${error.code}` : `couldn't start (${String(error.code ?? "unknown error")})`;
      resolve({ ok: false, stderr: stderr ?? "", failure });
    });
  });
}

/** The transcriptions of this process, queued: each starts once the one before it ended. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Transcribes `bytes` with ffmpeg and whisper-cli, one file at a time in the process (decision
 * 286-speech-flow-budget): whisper-cli uses every core, so pages run at once would slow each
 * other's runs past their timeout. The children get only PATH from `env`, run in the temp folder, and the folder is removed
 * whatever happens.
 */
export function transcribe(bytes: Uint8Array, tools: SpeechTools, caps: SpeechRunCaps = SPEECH_RUN_CAPS, env: NodeJS.ProcessEnv = process.env): Promise<TranscribeOutcome> {
  const next = queue.then(() => transcribeNow(bytes, tools, caps, env));
  queue = next.catch(() => undefined);
  return next;
}

async function transcribeNow(bytes: Uint8Array, tools: SpeechTools, caps: SpeechRunCaps, env: NodeJS.ProcessEnv): Promise<TranscribeOutcome> {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-speech-"));
  const childEnv: NodeJS.ProcessEnv = { PATH: env["PATH"] ?? "" };
  try {
    const input = join(dir, "media");
    const audio = join(dir, "audio.wav");
    writeFileSync(input, bytes, { mode: 0o600 });
    const converted = await run(tools.ffmpeg, ffmpegArgs(input, audio, caps.maxSeconds), dir, caps.ffmpegTimeoutMs, childEnv);
    rmSync(input, { force: true });
    if (!converted.ok) {
      // ffmpeg says it can't read a file by exiting with an error; a timeout is its own failure.
      return converted.failure!.startsWith("exited") ? { ok: false, reason: "not-decoded", detail: `ffmpeg ${converted.failure}: it found no audio it could read` } : { ok: false, reason: "transcriber-failed", detail: `ffmpeg ${converted.failure}` };
    }
    let wav: Buffer;
    try {
      wav = readFileSync(audio);
    } catch {
      return { ok: false, reason: "not-decoded", detail: "ffmpeg wrote no audio" };
    }
    const audioMs = wavDurationMs(wav);
    if (audioMs === null) return { ok: false, reason: "not-decoded", detail: "ffmpeg's output is not a WAV file" };
    const sourceMs = sourceDurationMs(converted.stderr);
    const loudest = maxVolumeDb(converted.stderr);
    if (audioMs === 0 || (loudest !== null && loudest < SILENCE_DB)) return { ok: true, transcription: { audioMs, sourceMs, silent: true, words: [] } };

    const prefix = join(dir, "transcript");
    const heard = await run(tools.whisper, whisperArgs(tools.model, audio, prefix), dir, caps.whisperTimeoutMs, childEnv);
    if (!heard.ok) return { ok: false, reason: "transcriber-failed", detail: `whisper-cli ${heard.failure}` };
    let words: HeardWord[];
    try {
      words = wordsOf(JSON.parse(readFileSync(`${prefix}.json`, "utf8")));
    } catch {
      return { ok: false, reason: "transcriber-failed", detail: "whisper-cli wrote no JSON transcript Vedilo could read" };
    }
    return { ok: true, transcription: { audioMs, sourceMs, silent: false, words } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
