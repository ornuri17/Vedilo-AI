// Fake ffmpeg and whisper-cli for the speech tests: shell scripts in a folder of their own, put on
// PATH through the probe's env. Each logs its arguments, and the size of the file it was given, to
// calls.log next to it. ffmpeg writes a WAV of the asked length and prints a loudness; whisper-cli
// writes the JSON transcript it is given. Neither reads the audio: they stand in for the programs.

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FakeTools {
  dir: string;
  /** The env to hand the probe: PATH is only the fakes' folder (and /bin for sh), WHISPER_MODEL a file named as the recipe expects. */
  env: NodeJS.ProcessEnv;
  /** Each call: the program and its arguments. */
  calls(): { program: string; args: string[]; inputBytes?: number }[];
  /** Sets what the next calls do. */
  set(behaviour: Partial<FakeBehaviour>): void;
  remove(): void;
}

export interface FakeBehaviour {
  /** The loudest sample ffmpeg prints. */
  maxVolumeDb: number;
  /** The WAV length ffmpeg writes, and the source length it prints. */
  audioMs: number;
  sourceMs: number;
  /** whisper-cli's tokens: text, from, to (ms) and probability. */
  tokens: [string, number, number, number][];
  /** Seconds each program sleeps first, to test the timeouts. */
  ffmpegSleep: number;
  whisperSleep: number;
  /** ffmpeg exits with this status (and writes nothing) when not 0. */
  ffmpegStatus: number;
}

const DEFAULT: FakeBehaviour = { maxVolumeDb: -12, audioMs: 2000, sourceMs: 2000, tokens: [], ffmpegSleep: 0, whisperSleep: 0, ffmpegStatus: 0 };

/** A 16 kHz mono 16-bit WAV of silence, `ms` long. */
export function silentWav(ms: number): Buffer {
  const bytes = Math.round((ms / 1000) * 16000) * 2;
  const wav = Buffer.alloc(44 + bytes);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + bytes, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}

const clock = (ms: number) => {
  const total = ms / 1000;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${(total % 60).toFixed(2).padStart(5, "0")}`;
};

const FFMPEG = `#!/bin/sh
here=$(dirname "$0")
sleep "$(cat "$here/ffmpeg-sleep")"
input=""; output=""; prev=""
for arg in "$@"; do
  if [ "$prev" = "-i" ]; then input="\${arg#file:}"; fi
  output="$arg"; prev="$arg"
done
output="\${output#file:}"
{ printf 'ffmpeg'; for arg in "$@"; do printf '\\t%s' "$arg"; done; printf '\\tINPUT_BYTES=%s\\n' "$(wc -c < "$input")"; } >> "$here/calls.log"
status=$(cat "$here/ffmpeg-status")
if [ "$status" != "0" ]; then echo "Invalid data found when processing input" >&2; exit "$status"; fi
cat "$here/ffmpeg-stderr" >&2
cp "$here/out.wav" "$output"
`;

const WHISPER = `#!/bin/sh
here=$(dirname "$0")
sleep "$(cat "$here/whisper-sleep")"
prefix=""; prev=""
for arg in "$@"; do
  if [ "$prev" = "-of" ]; then prefix="$arg"; fi
  prev="$arg"
done
{ printf 'whisper-cli'; for arg in "$@"; do printf '\\t%s' "$arg"; done; printf '\\n'; } >> "$here/calls.log"
cp "$here/transcript.json" "$prefix.json"
`;

export function fakeTools(): FakeTools {
  const dir = mkdtempSync(join(tmpdir(), "vedilo-fake-speech-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ffmpeg"), FFMPEG);
  writeFileSync(join(bin, "whisper-cli"), WHISPER);
  chmodSync(join(bin, "ffmpeg"), 0o755);
  chmodSync(join(bin, "whisper-cli"), 0o755);
  const model = join(dir, "ggml-large-v3-turbo-q5_0.bin");
  writeFileSync(model, "not a model");
  const set = (partial: Partial<FakeBehaviour>) => {
    const behaviour = { ...current, ...partial };
    current = behaviour;
    writeFileSync(join(bin, "ffmpeg-sleep"), String(behaviour.ffmpegSleep));
    writeFileSync(join(bin, "whisper-sleep"), String(behaviour.whisperSleep));
    writeFileSync(join(bin, "ffmpeg-status"), String(behaviour.ffmpegStatus));
    writeFileSync(join(bin, "ffmpeg-stderr"), `  Duration: ${clock(behaviour.sourceMs)}, start: 0.000000, bitrate: 256 kb/s\n[Parsed_volumedetect_0 @ 0x1] max_volume: ${behaviour.maxVolumeDb.toFixed(1)} dB\n`);
    writeFileSync(join(bin, "out.wav"), silentWav(behaviour.audioMs));
    const tokens = [["[_BEG_]", 0, 0, 1], ...behaviour.tokens, ["[_EOT_]", behaviour.audioMs, behaviour.audioMs, 1]] as const;
    writeFileSync(join(bin, "transcript.json"), JSON.stringify({ transcription: [{ tokens: tokens.map(([text, from, to, p]) => ({ text, offsets: { from, to }, p })) }] }));
  };
  let current = DEFAULT;
  set(DEFAULT);
  return {
    dir,
    env: { PATH: `${bin}:/bin:/usr/bin`, WHISPER_MODEL: model },
    calls() {
      const log = join(bin, "calls.log");
      if (!existsSync(log)) return [];
      return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => {
        const [program, ...rest] = line.split("\t");
        const last = rest.at(-1) ?? "";
        if (last.startsWith("INPUT_BYTES=")) return { program: program!, args: rest.slice(0, -1), inputBytes: Number(last.slice("INPUT_BYTES=".length).trim()) };
        return { program: program!, args: rest };
      });
    },
    set,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Tokens of a spoken sentence, as whisper-cli gives them: a leading space starts a word. */
export const SPOKEN: [string, number, number, number][] = [
  [" Welcome", 120, 520, 0.91], [" to", 560, 640, 0.99], [" the", 650, 760, 0.98], [" sign", 770, 1000, 0.93], ["-", 1000, 1010, 0.36], ["up", 1010, 1200, 0.99], [" page", 1210, 1480, 0.98], [".", 1480, 1500, 0.8],
];
