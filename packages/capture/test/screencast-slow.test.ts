// The flash probe's slow check (decision #222) against a fake CDP session, with no browser: the
// page's main thread and the restarted screencast's frame are timed, and either over 250 ms is slow.
// The wait for the frame doesn't depend on the recording's time left, so it holds at the limit too.

import { describe, expect, it } from "vitest";
import { FLASH_ANSWER_MAX_MS, FLASH_RESTART_WAIT_MS, slowToSend } from "../src/screencast.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A session whose main thread answers after `answerMs`, and whose restarted screencast sends a frame after `frameMs` (never when null). */
function fakeSession(answerMs: number, frameMs: number | null) {
  const sent: string[] = [];
  let frame = () => {};
  const session = {
    send: async (method: string) => {
      sent.push(method);
      if (method === "Runtime.getHeapUsage") await sleep(answerMs);
      if (method === "Page.startScreencast" && frameMs !== null) setTimeout(() => frame(), frameMs);
      return {};
    },
  };
  const nextFrame = () => new Promise<void>((resolve) => (frame = resolve));
  return { session: session as unknown as Parameters<typeof slowToSend>[0], nextFrame, sent };
}

describe("slowToSend", () => {
  it.each([
    { answerMs: 0, frameMs: 0, slow: false },
    { answerMs: 0, frameMs: 50, slow: false },
    { answerMs: 0, frameMs: 180, slow: false },
    { answerMs: 0, frameMs: 330, slow: true },
    { answerMs: 0, frameMs: 400, slow: true },
    { answerMs: 0, frameMs: 900, slow: true },
    { answerMs: 0, frameMs: null, slow: true },
    { answerMs: 330, frameMs: 0, slow: true },
  ])("main thread answers in $answerMs ms, restarted frame in $frameMs ms: slow is $slow", async ({ answerMs, frameMs, slow }) => {
    const { session, nextFrame } = fakeSession(answerMs, frameMs);
    expect(await slowToSend(session, nextFrame, {})).toBe(slow);
  });

  it("waits for the restarted frame past the answer limit, and no longer than its own wait", async () => {
    const { session, nextFrame, sent } = fakeSession(0, null);
    const asked = performance.now();
    expect(await slowToSend(session, nextFrame, {})).toBe(true);
    const took = performance.now() - asked;
    expect(took).toBeGreaterThanOrEqual(FLASH_RESTART_WAIT_MS - 5);
    expect(took).toBeLessThan(FLASH_RESTART_WAIT_MS + 500);
    expect(FLASH_RESTART_WAIT_MS).toBeGreaterThan(FLASH_ANSWER_MAX_MS);
    expect(sent).toEqual(["Runtime.getHeapUsage", "Page.stopScreencast", "Page.startScreencast"]);
  });

  it("doesn't restart the screencast when the main thread is already slow", async () => {
    const { session, nextFrame, sent } = fakeSession(330, 0);
    expect(await slowToSend(session, nextFrame, {})).toBe(true);
    expect(sent).toEqual(["Runtime.getHeapUsage"]);
  });
});
