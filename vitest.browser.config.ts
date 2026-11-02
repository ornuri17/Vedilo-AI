import { defineConfig } from "vitest/config";

// Tests that drive the preinstalled Chromium: capture tests on inline pages, and fixture self-checks.
// They run apart from the unit tests, which need no browser.
export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.browser.test.ts", "fixtures/harness/test/**/*.browser.test.ts", "fixtures/selfcheck/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
