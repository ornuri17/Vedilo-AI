// Speech to text without a browser (decision #275): reading whisper-cli's words, ffmpeg's loudness
// and length, the summary the probe stores, transcript cassettes, and a run of the two programs
// with fakes on PATH (caps, temp folder removed, no shell).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { scrubTranscription, SPEECH_CASSETTE_FORMAT, SpeechCassetteStore, speechKey, speechModeFromEnv, speechSummary } from "../src/index.ts";
import { ffmpegArgs, findSpeechTools, maxVolumeDb, sourceDurationMs, transcribe, wavDurationMs, whisperArgs, wordsOf, type Transcription } from "../src/speech-run.ts";
import { fakeTools, silentWav, SPOKEN } from "./speech-fakes.ts";

const tools = fakeTools();
const cassetteDir = mkdtempSync(join(tmpdir(), "vedilo-speech-cassettes-"));
afterAll(() => {
  tools.remove();
  rmSync(cassetteDir, { recursive: true, force: true });
});

const whisperJson = (tokens: [string, number, number, number][]) => ({ transcription: [{ tokens: tokens.map(([text, from, to, p]) => ({ text, offsets: { from, to }, p })) }] });

describe("whisper-cli's words", () => {
  it("joins tokens with no leading space to the word before, and leaves out special tokens and punctuation", () => {
    const words = wordsOf(whisperJson([["[_BEG_]", 0, 0, 1], ...SPOKEN, ["[_EOT_]", 1500, 1500, 1]]));
    expect(words.map((word) => word.text)).toEqual(["Welcome", "to", "the", "sign-up", "page."]);
    expect(words[3]).toEqual({ text: "sign-up", startMs: 770, endMs: 1200, p: 0.76 });
    expect(wordsOf(whisperJson([[" .", 0, 2990, 0.27]]))).toEqual([]);
  });

  it("ends a word at the end of its segment", () => {
    const json = { transcription: [{ tokens: [{ text: " Hello", offsets: { from: 0, to: 300 }, p: 0.9 }] }, { tokens: [{ text: "there", offsets: { from: 400, to: 600 }, p: 0.8 }] }] };
    expect(wordsOf(json).map((word) => word.text)).toEqual(["Hello", "there"]);
  });

  it("throws on output that isn't a transcript", () => {
    expect(() => wordsOf({})).toThrow(/no transcription/);
    expect(() => wordsOf(null)).toThrow(/no transcription/);
  });
});

describe("ffmpeg's output", () => {
  it("reads the loudest sample, silence and the source's length", () => {
    expect(maxVolumeDb("[Parsed_volumedetect_0 @ 0x1] max_volume: -2.4 dB")).toBe(-2.4);
    expect(maxVolumeDb("[Parsed_volumedetect_0 @ 0x1] max_volume: -91.0 dB")).toBe(-91);
    expect(maxVolumeDb("max_volume: -inf dB")).toBe(-Infinity);
    expect(maxVolumeDb("nothing")).toBeNull();
    expect(sourceDurationMs("  Duration: 00:01:02.50, start: 0.000000")).toBe(62_500);
    expect(sourceDurationMs("  Duration: N/A")).toBeNull();
  });

  it("reads a WAV file's length from its chunks", () => {
    expect(wavDurationMs(silentWav(1500))).toBe(1500);
    expect(wavDurationMs(Buffer.from("not a wav file at all"))).toBeNull();
  });

  it("reads only local files in media containers, and cuts at the cap", () => {
    const args = ffmpegArgs("/tmp/x/media", "/tmp/x/audio.wav", 60);
    expect(args).toEqual(expect.arrayContaining(["-protocol_whitelist", "file", "-nostdin", "-t", "60", "-ac", "1", "-ar", "16000"]));
    expect(args[args.indexOf("-format_whitelist") + 1]).not.toMatch(/hls|concat|m3u|playlist/);
    expect(args.slice(-1)).toEqual(["file:/tmp/x/audio.wav"]);
    expect(whisperArgs("/m.bin", "/a.wav", "/t")).toEqual(["-m", "/m.bin", "-f", "/a.wav", "-nt", "-np", "-nf", "-l", "auto", "-ojf", "-of", "/t"]);
  });
});

describe("the stored summary", () => {
  const base: Transcription = { audioMs: 4800, sourceMs: 4800, silent: false, words: [] };
  const word = (text: string, startMs: number, endMs: number, p = 0.9) => ({ text, startMs, endMs, p });

  it("finds speech at two words the model is sure of, with the first word's start and the last one's end", () => {
    expect(speechSummary({ ...base, words: [word("uh", 0, 100, 0.2), word("Welcome", 120, 520), word("page", 1210, 1480), word("hm", 1600, 1700, 0.3)] })).toEqual({ transcribedMs: 4800, speech: "found", words: 2, firstWordMs: 120, lastWordMs: 1480 });
  });

  it("gives none for silence or no words, and unclear for words the model isn't sure of", () => {
    expect(speechSummary({ ...base, silent: true })).toEqual({ transcribedMs: 4800, speech: "none" });
    expect(speechSummary(base)).toEqual({ transcribedMs: 4800, speech: "none" });
    expect(speechSummary({ ...base, words: [word("you", 0, 2990, 0.36)] })).toEqual({ transcribedMs: 4800, speech: "unclear" });
    expect(speechSummary({ ...base, words: [word("Thanks", 0, 900, 0.9)] })).toEqual({ transcribedMs: 4800, speech: "unclear" });
  });

  it("marks a transcription cut at the cap as partial", () => {
    expect(speechSummary({ ...base, audioMs: 60_000, sourceMs: 95_000 })).toEqual({ transcribedMs: 60_000, partial: true, speech: "none" });
    expect(speechSummary({ ...base, audioMs: 60_000, sourceMs: null })).toEqual({ transcribedMs: 60_000, speech: "none" });
  });
});

describe("transcript cassettes", () => {
  const store = new SpeechCassetteStore(cassetteDir);
  const transcription: Transcription = { audioMs: 1500, sourceMs: 1500, silent: false, words: [{ text: "Write", startMs: 0, endMs: 200, p: 0.9 }, { text: "ada@example.com", startMs: 300, endMs: 900, p: 0.8 }] };

  it("keys by the bytes, not by where they came from, and a changed byte is another key", () => {
    const bytes = Buffer.from("the same file");
    expect(speechKey(bytes)).toBe(speechKey(Buffer.from("the same file")));
    expect(speechKey(bytes)).not.toBe(speechKey(Buffer.from("the same filf")));
    expect(speechKey(bytes)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("writes the first transcript scrubbed, never overwrites it, and reads back what was written", () => {
    const key = speechKey(Buffer.from("clip one"));
    expect(store.read(key)).toBeNull();
    expect(store.writeFirst(key, transcription)).toBe(true);
    expect(store.writeFirst(key, { ...transcription, words: [] })).toBe(false);
    const read = store.read(key)!;
    expect(read).toEqual(scrubTranscription(transcription));
    expect(JSON.stringify(read)).not.toContain("ada@example.com");
    const file = JSON.parse(readFileSync(store.path(key), "utf8")) as Record<string, unknown>;
    expect(file["format"]).toBe(SPEECH_CASSETTE_FORMAT);
    expect(Object.keys(file).sort()).toEqual(["audioMs", "format", "key", "model", "recipe", "silent", "sourceMs", "words"]);
  });

  it("refuses a cassette that doesn't read", () => {
    const key = speechKey(Buffer.from("clip two"));
    store.writeFirst(key, transcription);
    const file = store.path(key);
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...data, recipe: "speech-recipe/0" }));
    expect(() => store.read(key)).toThrow(/wrong format, key, recipe or model/);
    writeFileSync(file, JSON.stringify({ ...data, words: [{ text: "x" }] }));
    expect(() => store.read(key)).toThrow(/malformed/);
    expect(() => store.path("not-a-key")).toThrow(/sha-256/);
  });
});

describe("the mode", () => {
  it("is live by default, and record or replay when VEDILO_SPEECH says so", () => {
    expect(speechModeFromEnv({})).toBe("live");
    expect(speechModeFromEnv({ VEDILO_SPEECH: "" })).toBe("live");
    expect(speechModeFromEnv({ VEDILO_SPEECH: "replay" })).toBe("replay");
    expect(speechModeFromEnv({ VEDILO_SPEECH: "record" })).toBe("record");
    expect(() => speechModeFromEnv({ VEDILO_SPEECH: "on" })).toThrow(/live, record or replay/);
  });
});

describe("a run of ffmpeg and whisper-cli", () => {
  const found = findSpeechTools(tools.env)!;
  const caps = { maxSeconds: 60, ffmpegTimeoutMs: 5_000, whisperTimeoutMs: 5_000 };
  const lastInputDir = () => dirname(tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!.args[tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!.args.indexOf("-i") + 1]!.replace(/^file:/, ""));

  it("finds the tools on PATH and the model, and nothing when one is missing", () => {
    expect(found).toEqual({ ffmpeg: join(tools.dir, "bin/ffmpeg"), whisper: join(tools.dir, "bin/whisper-cli"), model: tools.env["WHISPER_MODEL"] });
    expect(findSpeechTools({ ...tools.env, WHISPER_MODEL: join(tools.dir, "missing.bin") })).toBeNull();
    expect(findSpeechTools({ PATH: "/nonexistent", WHISPER_MODEL: tools.env["WHISPER_MODEL"] })).toBeNull();
    expect(findSpeechTools({ ...tools.env, WHISPER_MODEL: "relative.bin" })).toBeNull();
  });

  it("transcribes, hands ffmpeg the bytes in a temp folder, and removes the folder", async () => {
    tools.set({ tokens: SPOKEN, audioMs: 1500, sourceMs: 1500, maxVolumeDb: -8 });
    const outcome = await transcribe(Buffer.alloc(1234, 7), found, caps, tools.env);
    expect(outcome).toMatchObject({ ok: true, transcription: { audioMs: 1500, sourceMs: 1500, silent: false } });
    expect(outcome.ok && outcome.transcription.words.map((word) => word.text)).toEqual(["Welcome", "to", "the", "sign-up", "page."]);
    const ffmpeg = tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!;
    expect(ffmpeg.inputBytes).toBe(1234);
    expect(existsSync(lastInputDir())).toBe(false);
    expect(readdirSync(tmpdir()).filter((name) => name.startsWith("vedilo-speech-") && existsSync(join(tmpdir(), name, "media")))).toEqual([]);
  });

  it("doesn't run whisper-cli on silence", async () => {
    tools.set({ maxVolumeDb: -91, tokens: SPOKEN });
    const before = tools.calls().filter((call) => call.program === "whisper-cli").length;
    const outcome = await transcribe(Buffer.alloc(10, 1), found, caps, tools.env);
    expect(outcome).toEqual({ ok: true, transcription: { audioMs: 1500, sourceMs: 1500, silent: true, words: [] } });
    expect(tools.calls().filter((call) => call.program === "whisper-cli")).toHaveLength(before);
  });

  it("says ffmpeg couldn't read the file, and that a program ran out of time, and still removes the folder", async () => {
    tools.set({ maxVolumeDb: -8, ffmpegStatus: 1 });
    expect(await transcribe(Buffer.alloc(10, 1), found, caps, tools.env)).toEqual({ ok: false, reason: "not-decoded", detail: "ffmpeg exited with status 1: it found no audio it could read" });
    expect(existsSync(lastInputDir())).toBe(false);
    tools.set({ ffmpegStatus: 0, whisperSleep: 3 });
    const started = Date.now();
    expect(await transcribe(Buffer.alloc(10, 1), found, { ...caps, whisperTimeoutMs: 300 }, tools.env)).toEqual({ ok: false, reason: "transcriber-failed", detail: "whisper-cli ran out of its 300 ms" });
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(existsSync(lastInputDir())).toBe(false);
    tools.set({ whisperSleep: 0, ffmpegSleep: 3 });
    expect(await transcribe(Buffer.alloc(10, 1), found, { ...caps, ffmpegTimeoutMs: 300 }, tools.env)).toEqual({ ok: false, reason: "transcriber-failed", detail: "ffmpeg ran out of its 300 ms" });
    tools.set({ ffmpegSleep: 0 });
  });

  it("passes the length cap to ffmpeg", async () => {
    tools.set({ maxVolumeDb: -8, tokens: SPOKEN });
    await transcribe(Buffer.alloc(10, 1), found, { ...caps, maxSeconds: 12 }, tools.env);
    const args = tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!.args;
    expect(args[args.indexOf("-t") + 1]).toBe("12");
  });
});
