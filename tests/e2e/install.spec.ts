// The install path a real user depends on: Tabby is loaded unpacked from a folder, an update
// replaces that folder's contents, and Tabby reloads itself into the new version with every
// session and setting intact.
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { extensionIdOf, extensionPath, launch, startServers, type Servers } from "./harness";

declare const chrome: any;
let servers: Servers;
test.beforeAll(async () => { servers = await startServers(); });
test.afterAll(async () => { await servers?.close(); });

function stageInstall(version: string) {
  fs.mkdirSync(path.resolve("work"), { recursive: true });
  const work = fs.mkdtempSync(path.resolve("work/install-"));
  const folder = path.join(work, "tabby");
  fs.cpSync(extensionPath, folder, { recursive: true });
  const manifestPath = path.join(folder, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, version }));
  return { work, folder, manifest, manifestPath };
}

// Untestable here: Chrome unloads (instead of reloading) an extension that was loaded with
// --load-extension when it calls chrome.runtime.reload(), so automation sees the reload request but
// not the new version coming up. A user's "Load unpacked" install reloads into the new version.
// Manual check: copy a newer build into the install folder, open the popup, and confirm the
// version on chrome://extensions changes without clicking reload.
const extensionAlive = async (context: import("@playwright/test").BrowserContext, id: string) => {
  const probe = await context.newPage();
  try { await probe.goto(`chrome-extension://${id}/dashboard.html`); return await probe.evaluate(() => chrome.runtime.getManifest().version); }
  catch { return null; } finally { await probe.close().catch(() => {}); }
};

test("an install folder holding the running version never triggers a reload", async () => {
  const version = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8")).version;
  const { work, folder } = stageInstall(version);
  const context = await launch(path.join(work, "profile"), servers, folder);
  try {
    const id = await extensionIdOf(context);
    for (let i = 0; i < 3; i++) { const popup = await context.newPage(); await popup.goto(`chrome-extension://${id}/popup.html`); await popup.close(); }
    await new Promise((r) => setTimeout(r, 1500));
    expect(await extensionAlive(context, id)).toBe(version);
  } finally { await context.close(); fs.rmSync(work, { recursive: true, force: true }); }
});

test("replacing the install folder's contents makes Tabby reload, and the new version keeps sessions and settings", async () => {
  const { work, folder, manifest, manifestPath } = stageInstall("0.0.1");
  const profile = path.join(work, "profile");
  let context = await launch(profile, servers, folder);
  try {
    const id = await extensionIdOf(context);
    expect(await extensionAlive(context, id)).toBe("0.0.1");
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/dashboard.html`);
    await page.evaluate(async () => {
      await chrome.storage.local.set({
        sessions: [{ id: "keep-me", name: "Before update", createdAt: 1, windows: [{ tabs: [{ url: "https://example.com/kept" }] }] }],
        settings: { groupingMode: "subdomain", inactiveMinutes: 45 }
      });
    });
    await page.close();

    // What the installer does: replace the folder's contents with the new build.
    fs.cpSync(extensionPath, folder, { recursive: true, force: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));

    // Opening the popup checks the folder and asks Chrome to reload Tabby.
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`).catch(() => {});
    await expect.poll(() => extensionAlive(context, id), { timeout: 10_000 }).toBe(null);
    await context.close();

    // Chrome next starts the new version from the same folder: same ID, same storage.
    context = await launch(profile, servers, folder);
    expect(await extensionIdOf(context)).toBe(id);
    const after = await context.newPage();
    await after.goto(`chrome-extension://${id}/dashboard.html`);
    expect(await after.evaluate(() => chrome.runtime.getManifest().version)).toBe(manifest.version);
    const stored = await after.evaluate(() => chrome.storage.local.get(["sessions", "settings"]));
    expect(stored.sessions.map((s: { id: string }) => s.id)).toEqual(["keep-me"]);
    expect(stored.settings).toMatchObject({ groupingMode: "subdomain", inactiveMinutes: 45 });
    await expect(after.locator("details.session")).toContainText("Before update");
  } finally {
    await context.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("a first install has defaults on and the popup works with no saved data", async () => {
  const { work, folder } = stageInstall(JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8")).version);
  const context = await launch(path.join(work, "profile"), servers, folder);
  try {
    const id = await extensionIdOf(context);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    await expect(popup.locator("#focusStatus")).toHaveText("Focus hours are active: up to 3 tabs per limited domain across all windows.");
    const dash = await context.newPage();
    await dash.goto(`chrome-extension://${id}/dashboard.html`);
    await expect(dash.locator("#sessionList")).toContainText("No sessions yet.");
    await dash.getByRole("button", { name: "Saved" }).click();
    await expect(dash.locator("#savedCount")).toHaveText("0 URLs");
    await dash.getByRole("button", { name: "Settings" }).click();
    await expect(dash.locator('[data-setting="focusDomains"]')).toHaveValue("youtube.com\nreddit.com\nx.com\ninstagram.com\ntiktok.com");
    expect(await dash.evaluate(async () => (await chrome.storage.local.get("errorLog")).errorLog ?? [])).toEqual([]);
  } finally {
    await context.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});
