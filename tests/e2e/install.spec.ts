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
  for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".js"))) {
    const p = path.join(folder, file);
    fs.writeFileSync(p, fs.readFileSync(p, "utf8").replaceAll(`"${manifest.version}"`, JSON.stringify(version)));
  }
  return { work, folder, manifest, manifestPath };
}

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
          { message: "Unknown action: build-version", source: "action:build-version", version: newVersion, count: 1 },
          { message: "real new bug", source: "background", version: newVersion, count: 1 }
        ]
      });
    }, newVersion);
    await page.close();

    fs.cpSync(extensionPath, folder, { recursive: true, force: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));

    const worker = context.serviceWorkers().find((w) => w.url().includes(id))!;
    await worker.evaluate(() => { (self as any).reloadRequests = 0; chrome.runtime.reload = () => { (self as any).reloadRequests++; }; });
    await worker.evaluate(() => chrome.alarms.create("inactive-collapse", { when: Date.now() + 50, periodInMinutes: 1 }));
    await expect.poll(() => worker.evaluate(() => (self as any).reloadRequests), { timeout: 15_000 }).toBeGreaterThan(0);
    await context.close();

    context = await launchUpdated(profile, servers, folder, id, manifest.version);
    expect(await extensionIdOf(context)).toBe(id);
    const after = await context.newPage();
    await after.goto(`chrome-extension://${id}/dashboard.html`);
    expect(await after.evaluate(() => chrome.runtime.getManifest().version)).toBe(manifest.version);
    const stored = await after.evaluate(() => chrome.storage.local.get(["sessions", "settings"]));
    expect(stored.sessions.map((s: { id: string }) => s.id)).toEqual(["keep-me"]);
    expect(stored.settings).toMatchObject({ groupingMode: "subdomain", inactiveMinutes: 45 });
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
    fs.cpSync(extensionPath, folder, { recursive: true, force: true });
    ctx = await launch(profile, servers, folder);
    await check(ctx, id, ask);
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
      old = old.replace('var BUILD_VERSION = "0.0.1";', "var BUILD_VERSION = null;").replace(/case "build-version":[\s\S]*?\n(\s*)case /, "$1case ");
      if (old.includes('case "build-version"')) throw new Error("could not strip build-version from the old worker");
    }
    if (file === "popup.js" || file === "dashboard.js") old = old.replace('type: "build-version"', 'type: "focus-status"');
    return old;
  }, async (ctx, id) => {
    const worker = ctx.serviceWorkers().find((w) => w.url().includes(id)) || await ctx.waitForEvent("serviceworker");
    expect(await worker.evaluate(() => fetch("/service-worker.js").then((r) => r.text()).then((t) => t.includes('case "build-version"')))).toBe(true);
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${id}/popup.html`, { timeout: 5000 }).catch(() => {});
  });
});
