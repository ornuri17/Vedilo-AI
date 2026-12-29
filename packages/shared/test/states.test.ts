import { describe, expect, it } from "vitest";
import { DESKTOP_STATE_IDS, RUN_STATE_IDS, RUN_STATES, describeState, runState } from "../src/index.ts";

describe("run states", () => {
  it("names each state by its own id, with the two desktop sizes the benchmark runs at", () => {
    for (const id of RUN_STATE_IDS) expect(RUN_STATES[id].id).toBe(id);
    expect(DESKTOP_STATE_IDS.map((id) => RUN_STATES[id].viewport)).toEqual([{ width: 1280, height: 800 }, { width: 1440, height: 900 }]);
    expect(RUN_STATES.portrait.viewport).toEqual({ width: 800, height: 1280 });
    expect(RUN_STATES["small-320"].viewport.width).toBe(320);
  });

  it("finds a named state by id, and nothing for any other id", () => {
    expect(runState("zoom-200")).toBe(RUN_STATES["zoom-200"]);
    expect(runState("toString")).toBeUndefined();
    expect(runState("desktop-1024")).toBeUndefined();
  });

  it("says a state in words", () => {
    expect(describeState(RUN_STATES["desktop-1440"])).toBe("desktop-1440: 1440 by 900 pixels");
    expect(describeState(RUN_STATES["zoom-200"])).toBe("zoom-200: 1280 by 800 pixels at 200% zoom");
    expect(describeState(RUN_STATES["text-spacing"])).toBe(
      "text-spacing: 1280 by 800 pixels with text spacing (line height 1.5, paragraphs 2, letters 0.12, words 0.16 times the font size)",
    );
  });
});
