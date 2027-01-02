// Speech to text without a browser (decision #275): reading whisper-cli's words, ffmpeg's loudness
// and length, the summary the probe stores, transcript cassettes, and a run of the two programs
// with fakes on PATH (caps, temp folder removed, no shell).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { dataUrlBytes, percentDecodeBytes, scrubTranscription, SPEECH_CASSETTE_FORMAT, SPEECH_MODEL, SPEECH_RECIPE, SpeechCassetteStore, speechKey, speechModeFromEnv, speechSummary } from "../src/index.ts";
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

  it("takes the element's length when ffmpeg reads none, as for a streamed file", () => {
    expect(speechSummary({ ...base, audioMs: 60_000, sourceMs: null }, 75_000)).toEqual({ transcribedMs: 60_000, partial: true, speech: "none" });
    expect(speechSummary({ ...base, audioMs: 60_000, sourceMs: null }, 60_100)).toEqual({ transcribedMs: 60_000, speech: "none" });
    // What ffmpeg read wins over the element's length.
    expect(speechSummary({ ...base, audioMs: 60_000, sourceMs: 60_000 }, 75_000)).toEqual({ transcribedMs: 60_000, speech: "none" });
  });
});

describe("data: URLs", () => {
  /** Every byte value, twice, as a WAV-like file holds them. */
  const ALL_BYTES = Buffer.from([...Array.from({ length: 256 }, (_, byte) => byte), ...Array.from({ length: 256 }, (_, byte) => 255 - byte)]);
  const percentAll = (bytes: Buffer) => [...bytes].map((byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
  const bytesOf = (url: string, max = 1 << 20) => {
    const read = dataUrlBytes(url, max);
    return read.ok ? read.bytes : read.reason;
  };

  it("gives the exact bytes for every way a page may write the same file, so they share one key", () => {
    const cases: [string, string][] = [
      ["base64", `data:audio/wav;base64,${ALL_BYTES.toString("base64")}`],
      ["base64 with spaces and line breaks", `data:audio/wav;base64,${ALL_BYTES.toString("base64").replace(/(.{60})/g, "$1\r\n ")}`],
      ["base64 with percent-encoded + / =", `data:audio/wav;base64,${ALL_BYTES.toString("base64").replace(/\+/g, "%2B").replace(/\//g, "%2F").replace(/=/g, "%3D")}`],
      ["base64 with no padding", `data:audio/wav;base64,${ALL_BYTES.toString("base64").replace(/=+$/, "")}`],
      ["every byte percent-encoded, lower-case hex", `data:audio/wav,${percentAll(ALL_BYTES)}`],
      ["every byte percent-encoded, upper-case hex", `data:audio/wav,${percentAll(ALL_BYTES).toUpperCase()}`],
      ["printable ASCII as itself, the rest encoded", `data:audio/wav;codecs=1,${[...ALL_BYTES].map((byte) => (byte > 0x20 && byte < 0x7f && byte !== 0x25 ? String.fromCharCode(byte) : `%${byte.toString(16).padStart(2, "0")}`)).join("")}`],
    ];
    const key = speechKey(ALL_BYTES);
    for (const [name, url] of cases) {
      const bytes = bytesOf(url);
      expect(Buffer.isBuffer(bytes), name).toBe(true);
      expect(speechKey(bytes as Buffer), name).toBe(key);
    }
  });

  it("decodes as the URL standard does and never throws: a stray % stays, other characters are their UTF-8 bytes", () => {
    const cases: [string, number[]][] = [
      ["%", [0x25]],
      ["%G1%4", [0x25, 0x47, 0x31, 0x25, 0x34]],
      ["%ff%FE%00", [0xff, 0xfe, 0x00]],
      ["é", [0xc3, 0xa9]],
      ["%C3%A9", [0xc3, 0xa9]],
      ["%E9", [0xe9]],
      ["😀", [0xf0, 0x9f, 0x98, 0x80]],
      ["", []],
    ];
    for (const [text, bytes] of cases) expect([...percentDecodeBytes(text)], text).toEqual(bytes);
  });

  it("names a data: URL that won't decode, and one over the cap", () => {
    expect(bytesOf("data:audio/wav;base64")).toBe("bad-data-url");
    expect(bytesOf("data:audio/wav;base64,AAAA*AAA")).toBe("bad-data-url");
    expect(bytesOf("data:audio/wav;base64,AAAAA")).toBe("bad-data-url");
    expect(bytesOf("data:audio/wav;base64,AA=A")).toBe("bad-data-url");
    expect(bytesOf(`data:audio/wav,${percentAll(ALL_BYTES)}`, ALL_BYTES.length - 1)).toBe("too-large");
    expect(bytesOf(`data:audio/wav;base64,${ALL_BYTES.toString("base64")}`, ALL_BYTES.length - 1)).toBe("too-large");
    expect(Buffer.isBuffer(bytesOf(`data:audio/wav,${percentAll(ALL_BYTES)}`, ALL_BYTES.length))).toBe(true);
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
    expect(Object.keys(file).sort()).toEqual(["audioMs", "format", "model", "recipe", "silent", "sourceMs", "words"]);
  });

  it("writes no line that agentd's pre-push hook takes for a secret (decision 305-speech-cassette-no-key-line)", () => {
    // The hook refuses an added line with token, secret, password or key (any case) next to a run of 32 or more
    // [A-Za-z0-9+/_-] characters that is all hex. The file name is the key, so the file must not repeat it.
    const key = speechKey(Buffer.from("clip for the hook"));
    store.writeFirst(key, transcription);
    const lines = readFileSync(store.path(key), "utf8").split("\n");
    const keyword = /token|secret|password|key/i;
    const hexRuns = (line: string) => (line.match(/[A-Za-z0-9+/_-]{32,}={0,2}/g) ?? []).filter((run) => /^[0-9a-f]+={0,2}$/i.test(run));
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.filter((line) => /key/i.test(line))).toEqual([]);
    expect(lines.filter((line) => keyword.test(line) && hexRuns(line).length > 0)).toEqual([]);
    expect(readFileSync(store.path(key), "utf8")).not.toContain(key);
  });

  it("refuses a v1 cassette, the shape that repeated its key, with the wrong-format error", () => {
    const key = speechKey(Buffer.from("clip three"));
    const v1 = { format: "vedilo.speech-cassette/v1", key, recipe: SPEECH_RECIPE, model: SPEECH_MODEL, ...scrubTranscription(transcription) };
    writeFileSync(store.path(key), `${JSON.stringify(v1, null, 2)}\n`);
    expect(() => store.read(key)).toThrow(/wrong format, recipe or model/);
    expect(store.writeFirst(key, transcription)).toBe(false);
    expect(JSON.parse(readFileSync(store.path(key), "utf8")).format).toBe("vedilo.speech-cassette/v1");
  });

  it("refuses a cassette that doesn't read", () => {
    const key = speechKey(Buffer.from("clip two"));
    store.writeFirst(key, transcription);
    const file = store.path(key);
    const data = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...data, recipe: "speech-recipe/0" }));
    expect(() => store.read(key)).toThrow(/wrong format, recipe or model/);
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

  it("runs one file at a time in the process, and a failed run doesn't hold up the next (decision 286-speech-flow-budget)", async () => {
    tools.set({ maxVolumeDb: -8, tokens: SPOKEN, whisperSleep: 1 });
    const started = Date.now();
    const ended: number[] = [];
    const runs = [0, 1, 2].map((index) => transcribe(Buffer.alloc(10, index), found, index === 0 ? { ...caps, whisperTimeoutMs: 300 } : caps, tools.env).then((outcome) => (ended.push(Date.now() - started), outcome)));
    const outcomes = await Promise.all(runs);
    expect(outcomes.map((outcome) => outcome.ok)).toEqual([false, true, true]);
    // The first runs out of its 300 ms; the two after it sleep 1 s each, one after the other.
    expect(ended[2]! - ended[1]!).toBeGreaterThanOrEqual(900);
    expect(ended[1]!).toBeGreaterThanOrEqual(1_200);
    tools.set({ whisperSleep: 0 });
  });

  it("passes the length cap to ffmpeg", async () => {
    tools.set({ maxVolumeDb: -8, tokens: SPOKEN });
    await transcribe(Buffer.alloc(10, 1), found, { ...caps, maxSeconds: 12 }, tools.env);
    const args = tools.calls().filter((call) => call.program === "ffmpeg").at(-1)!.args;
    expect(args[args.indexOf("-t") + 1]).toBe("12");
  });
});
