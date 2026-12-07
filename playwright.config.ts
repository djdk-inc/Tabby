import { defineConfig } from "@playwright/test";
const out = process.env.TABBY_PW_OUT || "work/playwright";
export default defineConfig({
  testDir: "tests/e2e",
  testMatch: /.*\.spec\.ts$/,
  timeout: 45_000,
  workers: Number(process.env.TABBY_PW_WORKERS) || "100%",
  outputDir: `${out}/test-results`,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["json", { outputFile: `${out}/results.json` }], ...(process.env.CI ? [["github"] as ["github"]] : [])],
  use: { trace: "retain-on-failure" }
});
