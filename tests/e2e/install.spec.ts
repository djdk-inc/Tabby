// The install path a real user depends on: Tabby is loaded unpacked from a folder, an update
// replaces that folder's contents, and Tabby reloads itself into the new version with every
// session and setting intact.
import { test, expect } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { extensionIdOf, extensionPath, launch, launchUpdated, startServers, type Servers } from "./harness";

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
  // The build stamps its version into the code too; an old install has old code, not just an old manifest.
  for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".js"))) {
    const p = path.join(folder, file);
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll(`"${manifest.version}"`, JSON.stringify(version)));
  }
  return { work, folder, manifest, manifestPath };
}

// Untestable here: Chrome unloads (instead of reloading) an extension that was loaded with
// --load-extension when it calls chrome.runtime.reload(), so automation sees the reload request but
// not the new version coming up. A user's "Load unpacked" install reloads into the new version.
// Manual check: copy a newer build into the install folder, open the popup, and confirm the
// version on chrome://extensions changes without clicking reload.
const extensionAlive = async (context: import("@playwright/test").BrowserContext, id: string) => {
  const probe = await context.newPage();
  try { await probe.goto(`chrome-extension://${id}/dashboard.html`, { timeout: 5000 }); return await probe.evaluate(() => chrome.runtime.getManifest().version); }
  catch { return null; } finally { await probe.close().catch(() => {}); }
};

test("an install folder holding the running version never triggers a reload", async () => {
  const version = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8")).version;
  const { work, folder } = stageInstall(version);
  const context = await launch(path.join(work, "profile"), servers, folder);
  try {
    const id = await extensionIdOf(context);
    const worker = context.serviceWorkers().find((w) => w.url().includes(id))!;
    await worker.evaluate(() => { (self as any).reloadRequests = 0; chrome.runtime.reload = () => { (self as any).reloadRequests++; }; });
    await worker.evaluate(() => chrome.alarms.create("inactive-collapse", { when: Date.now() + 50, periodInMinutes: 1 }));
    for (let i = 0; i < 3; i++) { const popup = await context.newPage(); await popup.goto(`chrome-extension://${id}/popup.html`); await popup.close(); }
    await new Promise((r) => setTimeout(r, 2000));
    expect(await worker.evaluate(() => (self as any).reloadRequests)).toBe(0);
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
    const newVersion = manifest.version;
    await page.evaluate(async (newVersion) => {
      await chrome.storage.local.set({
        sessions: [{ id: "keep-me", name: "Before update", createdAt: 1, windows: [{ tabs: [{ url: "https://example.com/kept" }] }] }],
        settings: { groupingMode: "subdomain", inactiveMinutes: 45 },
        errorLog: [
          { message: "old bug", source: "background", version: "0.0.1", count: 1 },
          // What a stale pre-2.6.3 worker logs when a page asks its version; it carries the new version.
          { message: "Unknown action: build-version", source: "action:build-version", version: newVersion, count: 1 },
          { message: "real new bug", source: "background", version: newVersion, count: 1 }
        ]
      });
    }, newVersion);
    await page.close();

    // What the installer does: replace the folder's contents with the new build.
    fs.cpSync(extensionPath, folder, { recursive: true, force: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));

    // The running worker checks the folder on its per-minute alarm. Fire that alarm now and record the
    // reload Tabby asks for. (A real chrome.runtime.reload() on an extension loaded by command-line flag
    // unloads it in some Chromium builds, so the request is recorded here and the new version is
    // verified on the next start below.)
    const worker = context.serviceWorkers().find((w) => w.url().includes(id))!;
    await worker.evaluate(() => { (self as any).reloadRequests = 0; chrome.runtime.reload = () => { (self as any).reloadRequests++; }; });
    await worker.evaluate(() => chrome.alarms.create("inactive-collapse", { when: Date.now() + 50, periodInMinutes: 1 }));
    await expect.poll(() => worker.evaluate(() => (self as any).reloadRequests), { timeout: 15_000 }).toBeGreaterThan(0);
    await context.close();

    // Chrome next starts the new version from the same folder: same ID, same storage. If Chrome kept the
    // old worker code, Tabby reloads it on start (see the stale-worker tests), which in automation unloads
    // the extension until the following start.
    context = await launchUpdated(profile, servers, folder, id, manifest.version);
    expect(await extensionIdOf(context)).toBe(id);
    const after = await context.newPage();
    await after.goto(`chrome-extension://${id}/dashboard.html`);
    expect(await after.evaluate(() => chrome.runtime.getManifest().version)).toBe(manifest.version);
    const stored = await after.evaluate(() => chrome.storage.local.get(["sessions", "settings"]));
    expect(stored.sessions.map((s: { id: string }) => s.id)).toEqual(["keep-me"]);
    expect(stored.settings).toMatchObject({ groupingMode: "subdomain", inactiveMinutes: 45 });
    // The new worker keeps only its own version's real errors.
    await expect.poll(() => after.evaluate(async () => ((await chrome.storage.local.get("errorLog")).errorLog ?? []).map((e: { message: string }) => e.message))).toEqual(["real new bug"]);
    await expect(after.locator("details.session")).toContainText("Before update");
  } finally {
    await context.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

test("a first install has the focus limit off, the other defaults on, and works with no saved data", async () => {
  const { work, folder } = stageInstall(JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8")).version);
  const context = await launch(path.join(work, "profile"), servers, folder);
  try {
    const id = await extensionIdOf(context);
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`);
    // Off by default (feature flag focusLimitOnByDefault): a fourth tab on a listed site stays open.
    await expect(popup.locator("#focusStatus")).toHaveText("Focus tab limits are off. Configure them in Settings.");
    const onX = async () => (await popup.evaluate(() => chrome.tabs.query({}))).filter((t: { url?: string; pendingUrl?: string }) => (t.pendingUrl || t.url || "").includes("first-install-")).length;
    for (let i = 1; i <= 4; i++) await popup.evaluate((url) => chrome.tabs.create({ url, active: false }), `https://x.com/first-install-${i}`);
    await expect.poll(onX).toBe(4);
    await popup.waitForTimeout(1500);
    expect(await onX()).toBe(4);
    const dash = await context.newPage();
    await dash.goto(`chrome-extension://${id}/dashboard.html`);
    await expect(dash.locator("#sessionList")).toContainText("No sessions yet.");
    await dash.getByRole("button", { name: "Saved" }).click();
    await expect(dash.locator("#savedCount")).toHaveText("0 URLs");
    await dash.getByRole("button", { name: "Settings" }).click();
    await expect(dash.locator('[data-setting="focusLimitEnabled"]')).not.toBeChecked();
    await expect(dash.locator('[data-setting="focusDomains"]')).toHaveValue("youtube.com\nreddit.com\nx.com\ninstagram.com\ntiktok.com");
    expect(await dash.evaluate(async () => (await chrome.storage.local.get("errorLog")).errorLog ?? [])).toEqual([]);
  } finally {
    await context.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// After a folder update followed by a browser restart, Chrome can keep running the old service worker
// script it cached in the profile while reporting the new manifest. These tests build an "old" copy of
// Tabby, update the folder while Chrome is closed, restart, and check Tabby asks Chrome to reload: the
// worker itself (2.6.3+ code knows its own version) or the popup (older workers cannot say).
// What Chrome does with an automation-loaded extension after that reload differs between Chromium
// builds (it unloads it; some bring it back on the next start, some do not), so the tests stop at the
// reload request. That the reload brings up the new code is checked by hand (see AGENTS.md).
async function staleWorkerScenario(makeOld: (code: string, file: string, version: string) => string, check: (ctx: import("@playwright/test").BrowserContext, id: string, ask: (msg: object) => Promise<any>) => Promise<void>) {
  const version = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8")).version;
  fs.mkdirSync(path.resolve("work"), { recursive: true });
  const work = fs.mkdtempSync(path.resolve("work/stale-"));
  const folder = path.join(work, "tabby"), profile = path.join(work, "profile");
  fs.cpSync(extensionPath, folder, { recursive: true });
  for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".js") || f === "manifest.json")) {
    const p = path.join(folder, file);
    fs.writeFileSync(p, makeOld(fs.readFileSync(p, "utf8"), file, version));
  }
  let ctx = await launch(profile, servers, folder);
  const ask = async (msg: object) => {
    const page = await ctx.newPage();
    try { await page.goto(`chrome-extension://${id}/dashboard.html`, { timeout: 5000 }); return await page.evaluate((m) => chrome.runtime.sendMessage(m), msg); }
    catch { return null; } finally { await page.close().catch(() => {}); }
  };
  const id = await extensionIdOf(ctx);
  try {
    expect((await ask({ type: "focus-status" }))?.ok).toBe(true);
    await ctx.close();
    fs.cpSync(extensionPath, folder, { recursive: true, force: true }); // the update, while Chrome is closed
    ctx = await launch(profile, servers, folder);
    await check(ctx, id, ask);
    // Tabby asked Chrome to reload: the old code is gone (the extension is unloaded, or back as the new code).
    await expect.poll(async () => { const r = await ask({ type: "build-version" }); return r === null || r.version === version; }, { timeout: 15_000 }).toBe(true);
  } finally {
    await ctx.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
}

test("a worker left running old code after an update and restart asks Chrome to reload it", async () => {
  await staleWorkerScenario((code, _file, version) => code.replaceAll(`"${version}"`, '"0.0.1"'), async () => {});
});

test("a worker too old to report its version (before 2.6.3) is reloaded when the popup opens", async () => {
  await staleWorkerScenario((code, file, version) => {
    let old = code.replaceAll(`"${version}"`, '"0.0.1"');
    if (file === "service-worker.js") {
      // Before 2.6.3 the worker neither knew its own version nor answered "build-version".
      old = old.replace('var BUILD_VERSION = "0.0.1";', "var BUILD_VERSION = null;").replace(/case "build-version":[\s\S]*?\n(\s*)case /, "$1case ");
      if (old.includes('case "build-version"')) throw new Error("could not strip build-version from the old worker");
    }
    // Pages before 2.6.3 did not check the worker's version either.
    if (file === "popup.js" || file === "dashboard.js") old = old.replace('type: "build-version"', 'type: "focus-status"');
    return old;
  }, async (ctx, id) => {
    // The bug: after the update and restart, the worker still runs the old code. (Asked from a fresh
    // page this would itself trigger the reload, so the worker is asked directly.)
    const worker = ctx.serviceWorkers().find((w) => w.url().includes(id)) || await ctx.waitForEvent("serviceworker");
    expect(await worker.evaluate(() => fetch("/service-worker.js").then((r) => r.text()).then((t) => t.includes('case "build-version"')))).toBe(true); // new code on disk
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`, { timeout: 5000 }).catch(() => {});
  });
});
