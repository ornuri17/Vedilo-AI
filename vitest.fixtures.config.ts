import { defineConfig } from "vitest/config";

// Fixture self-checks drive the preinstalled Chromium, so they run apart from the unit tests.
export default defineConfig({
  test: {
    include: ["fixtures/selfcheck/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
