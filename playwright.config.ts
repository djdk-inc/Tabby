import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: /.*\.spec\.ts$/,
  timeout: 45_000,
  workers: 1,
  // One retry in CI only, and a retried pass is still reported as flaky so it gets fixed.
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["json", { outputFile: "work/playwright-results.json" }], ...(process.env.CI ? [["github"] as ["github"]] : [])],
  use: { trace: "retain-on-failure" }
});
