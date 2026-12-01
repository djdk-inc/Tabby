// Feature flags (src/flags.ts) set each feature's default. These tests read the registry, so a new
// flag is covered without editing them.
import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FLAG_NAMES, FLAG_REGISTRY } from "../../src/flags";
import { extensionIdOf, extensionPath, launch, startServers, type Servers } from "./harness";

declare const chrome: any;
let servers: Servers;
test.beforeAll(async () => { servers = await startServers(); });
test.afterAll(async () => { await servers?.close(); });

async function firstInstallSettings(extensionDir: string) {
  fs.mkdirSync(path.resolve("work"), { recursive: true });
  const work = fs.mkdtempSync(path.resolve("work/flags-"));
  const context = await launch(path.join(work, "profile"), servers, extensionDir);
  try {
    const id = await extensionIdOf(context);
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/dashboard.html#settings`);
    const checkboxes: Record<string, boolean | null> = {};
    for (const name of FLAG_NAMES) {
      const box = page.locator(`input[type=checkbox][data-setting="${name}"]`);
      checkboxes[name] = (await box.count()) ? await box.isChecked() : null;
    }
    return { context, page, id, checkboxes, cleanup: async () => { await context.close(); fs.rmSync(work, { recursive: true, force: true }); } };
  } catch (error) { await context.close(); throw error; }
}

test("every flag's default is what a first install shows in Settings, and every flag has a Settings switch", async () => {
  const { checkboxes, cleanup } = await firstInstallSettings(extensionPath);
  try {
    expect(checkboxes).toEqual(Object.fromEntries(FLAG_NAMES.map((name) => [name, FLAG_REGISTRY[name].default])));
  } finally { await cleanup(); }
});

test("a build with every flag flipped starts with every feature flipped", async () => {
  const flipped = path.resolve(fs.mkdtempSync(path.resolve("work/flipped-dist-")));
  const spec = FLAG_NAMES.map((name) => `${name}=${!FLAG_REGISTRY[name].default}`).join(",");
  execFileSync("bun", ["scripts/build.ts"], { env: { ...process.env, TABBY_OUTDIR: flipped, TABBY_FLAGS: spec }, stdio: "pipe" });
  const { checkboxes, cleanup } = await firstInstallSettings(flipped);
  try {
    expect(checkboxes).toEqual(Object.fromEntries(FLAG_NAMES.map((name) => [name, !FLAG_REGISTRY[name].default])));
  } finally { await cleanup(); fs.rmSync(flipped, { recursive: true, force: true }); }
});

test("with the default flags, a tab navigating to a page already open is not closed", async () => {
  const { context, page, cleanup } = await firstInstallSettings(extensionPath);
  try {
    const url = `${servers.origin}/a?dup-default=1`;
    for (let i = 0; i < 2; i++) await page.evaluate((u) => chrome.tabs.create({ url: u, active: false }), url);
    await page.waitForTimeout(2000);
    const open = (await page.evaluate(() => chrome.tabs.query({}))).filter((t: { url?: string }) => t.url === url);
    expect(open).toHaveLength(2);
    void context;
  } finally { await cleanup(); }
});

test("a setting the user changes is stored on its own, so the other settings keep following their flags", async () => {
  const { page, cleanup } = await firstInstallSettings(extensionPath);
  try {
    await page.locator('[data-setting="groupingMode"]').selectOption("subdomain");
    await expect(page.getByText("Saved.")).toBeVisible();
    expect(await page.evaluate(async () => (await chrome.storage.local.get("settings")).settings)).toEqual({ groupingMode: "subdomain" });
  } finally { await cleanup(); }
});
