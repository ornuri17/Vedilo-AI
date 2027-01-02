import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CassetteStore, DEFAULT_CASSETTE_DIR, DESCRIPTIVE_PROMPT_VERSION, ERROR_PREVENTION_PROMPT_VERSION, ERROR_SUGGESTION_PROMPT_VERSION, MEDIA_FRAMES_PROMPT_VERSION, MEDIA_FRAMES_RULE, PAGE_TIMER_PROMPT_VERSION, requestKey, scrubRequest } from "../../src/index.ts";
import { rules } from "../fakes.ts";

const CURRENT_PROMPT: Record<string, string> = {
  "rule.forms.error-suggestion": ERROR_SUGGESTION_PROMPT_VERSION,
  "rule.labels.descriptive": DESCRIPTIVE_PROMPT_VERSION,
  "rule.timing.page-timer": PAGE_TIMER_PROMPT_VERSION,
  "rule.forms.error-prevention": ERROR_PREVENTION_PROMPT_VERSION,
  // The frame questions of the 1.2.2, 1.2.3 and 1.2.5 checks, kept under the 1.2.2 rule (decision #286).
  [MEDIA_FRAMES_RULE.ruleId]: MEDIA_FRAMES_PROMPT_VERSION,
};

describe("the committed cassettes", () => {
  const store = new CassetteStore(DEFAULT_CASSETTE_DIR);
  const folders = readdirSync(DEFAULT_CASSETTE_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory());

  it("are in a folder of a rule that exists and asks the model", () => {
    for (const folder of folders) {
      expect(rules.latest(folder.name), `${folder.name} is not a rule`).toBeDefined();
      expect(CURRENT_PROMPT[folder.name], `${folder.name} has no check that asks a model`).toBeDefined();
    }
  });

  for (const folder of folders) {
    const files = readdirSync(join(DEFAULT_CASSETTE_DIR, folder.name)).filter((name) => name.endsWith(".json"));
    it(`${folder.name}: ${files.length} cassettes, each file named by its key, which is the key of its own request`, () => {
      for (const file of files) {
        const key = file.replace(/\.json$/, "");
        const read = store.read(folder.name, key);
        expect(read.found && "cassette" in read, `${file} is invalid: ${JSON.stringify(read)}`).toBe(true);
        if (!read.found || !("cassette" in read)) continue;
        const { cassette } = read;
        expect(cassette.request.ruleId).toBe(folder.name);
        expect(requestKey(cassette.modelId, cassette.request), `${file}: the key isn't its request's key`).toBe(key);
        // A recorded request is already scrubbed; scrubbing it again must not change it.
        expect(requestKey(cassette.modelId, scrubRequest(cassette.request)), `${file}: not stable under scrubbing`).toBe(key);
        expect(cassette.request.promptVersion, `${file} was recorded with an old prompt`).toBe(CURRENT_PROMPT[folder.name]);
      }
    });
  }

  it("has a cassettes folder", () => {
    expect(existsSync(DEFAULT_CASSETTE_DIR)).toBe(true);
  });
});
