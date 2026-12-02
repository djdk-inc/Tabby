import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { packageRelease } from "../../scripts/package";
import { FLAG_DEFAULTS } from "../../src/flags";

const root = path.resolve(import.meta.dir, "../..");
const OLD = process.env.TABBY_OLD_VERSION || "2.6.1";
const HEADED = process.env.TABBY_HEADED === "1";
const CHROME = process.env.TABBY_CHROME_PATH || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
  : "/usr/bin/google-chrome");
const RELOAD_WAIT_MS = 120_000;
const SHOTS = path.join(root, "work", "chrome");

const t0 = Date.now();
const note = (msg: string) => console.log(`+${Math.round((Date.now() - t0) / 1000)}s ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function within<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`timeout ${ms}ms: ${label}`)), ms))]);
}
const closedByReload = (e: unknown) => /detached|Target closed|context was destroyed|Session closed|ERR_ABORTED|timeout/i.test(String(e));

const DEEP = `function deep(sel, root = document) { const hit = root.querySelector(sel); if (hit) return hit;
  for (const el of root.querySelectorAll("*")) if (el.shadowRoot) { const f = deep(sel, el.shadowRoot); if (f) return f; } return null; }`;

interface Card { listed: boolean; version: string | null; enabled: boolean | null }

class Run {
  work = mkdtempSync(path.join(os.tmpdir(), "tabby-chrome-"));
  folder = path.join(this.work, "Tabby");
  profile = path.join(this.work, "profile");
  downloads = path.join(this.work, "downloads");
  browser!: Browser;
  id = "";
  servers!: { httpsPort: number; close(): Promise<void> };
  hosts: string[] = [];

  install(env: Record<string, string>): string {
    const r = Bun.spawnSync(["sh", path.join(root, "install.sh")], { env: { ...process.env, TABBY_DIR: this.folder, ...env } });
    const out = `${r.stdout}${r.stderr}`.trim();
    assert.equal(r.exitCode, 0, `install.sh failed: ${out}`);
    return out.split("\n")[0] ?? "";
  }

  async launch(): Promise<void> {
    mkdirSync(path.join(this.profile, "Default"), { recursive: true });
    mkdirSync(this.downloads, { recursive: true });
    const prefs = path.join(this.profile, "Default", "Preferences");
    if (!existsSync(prefs)) writeFileSync(prefs, JSON.stringify({ download: { default_directory: this.downloads, prompt_for_download: false, directory_upgrade: true } }));
    const rules = this.hosts.map((h) => `MAP ${h} 127.0.0.1:${this.servers.httpsPort}`).join(",");
    this.browser = await puppeteer.launch({
      executablePath: CHROME, headless: !HEADED, pipe: true, enableExtensions: true, userDataDir: this.profile, defaultViewport: null,
      args: ["--no-first-run", "--no-default-browser-check", "--window-size=1280,860", `--host-resolver-rules=${rules}`, "--ignore-certificate-errors", "--no-proxy-server"]
    });
  }

  async card(shot?: string): Promise<Card> {
    const page = await this.browser.newPage();
    await page.goto("chrome://extensions");
    await sleep(700);
    await page.evaluate(`(() => { ${DEEP}; const t = deep("#devMode"); if (t && !t.checked) t.click(); })()`);
    await sleep(500);
    const card = await page.evaluate(`(() => { ${DEEP}; const item = deep("extensions-item#${this.id}");
      if (!item) return { listed: false, version: null, enabled: null };
      const v = item.shadowRoot.querySelector("#version"), t = item.shadowRoot.querySelector("#enableToggle");
      return { listed: true, version: v ? v.textContent.trim() : null, enabled: t ? t.checked : null }; })()`) as Card;
    if (shot) await page.screenshot({ path: path.join(SHOTS, `${shot}-extensions.png`) });
    await page.close();
    return card;
  }

  async fireUpdateCheck(): Promise<void> {
    const target = this.browser.targets().find((t) => t.type() === "service_worker" && t.url().startsWith(`chrome-extension://${this.id}/`));
    const worker = target ? await within(target.worker(), 3000, "attach worker").catch(() => null) : null;
    if (worker) {
      await within(worker.evaluate(() => chrome.alarms.create("inactive-collapse", { when: Date.now() + 50, periodInMinutes: 1 })), 3000, "fire alarm").catch(() => {});
      return;
    }
    const page = await this.browser.newPage();
    await page.goto("https://example.com/").catch(() => {});
  }

  async waitForCard(version: string): Promise<number> {
    const start = Date.now();
    await this.fireUpdateCheck();
    while (Date.now() - start < RELOAD_WAIT_MS) {
      if ((await this.card().catch(() => null))?.version === version) return Math.round((Date.now() - start) / 1000);
      await sleep(1000);
    }
    assert.fail(`chrome://extensions still shows ${(await this.card()).version} after ${RELOAD_WAIT_MS / 1000}s; expected ${version} with no reload click`);
  }

  async inTabbyPage<T>(label: string, fn: (p: Page) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const page = await this.browser.newPage();
      try {
        await page.goto(`chrome-extension://${this.id}/dashboard.html`);
        await sleep(1500);
        return await within(fn(page), 30_000, label);
      } catch (e) {
        if (!closedByReload(e)) throw e;
        note(`${label}: Tabby reloaded under the page; retrying`);
        await sleep(3000);
      } finally { await page.close().catch(() => {}); }
    }
    throw new Error(`${label}: the page kept closing`);
  }

  async popup(shot: string): Promise<{ text: string; manifest: string; workerBuild: string | null }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const anchor = (await this.browser.pages()).find((p) => p.url().startsWith("http")) ?? await this.browser.newPage();
      const target = await this.inTabbyPage("open popup", async (p) => {
        const opened = this.browser.waitForTarget((t) => t.url() === `chrome-extension://${this.id}/popup.html`, { timeout: 6000 });
        await anchor.bringToFront();
        await p.evaluate(() => chrome.action.openPopup());
        return await opened;
      });
      const page = await target.asPage();
      try {
        await page.waitForFunction(() => { const s = document.querySelector("#focusStatus")?.textContent ?? ""; return s && !s.startsWith("Checking"); }, { timeout: 10_000 });
        const text = (await page.$eval("#focusStatus", (e) => e.textContent ?? "")).trim();
        const manifest = await page.evaluate(() => chrome.runtime.getManifest().version);
        const workerBuild = await page.evaluate(() => chrome.runtime.sendMessage({ type: "build-version" })
          .then((r: { ok?: boolean; version?: string }) => (r.ok ? r.version ?? null : null)).catch(() => null));
        await page.screenshot({ path: path.join(SHOTS, `${shot}-popup.png`) }).catch(() => {});
        await page.close().catch(() => {});
        return { text, manifest, workerBuild };
      } catch (e) {
        if (!closedByReload(e)) throw e;
        note("popup closed by a Tabby reload; reopening");
        await sleep(3000);
      }
    }
    throw new Error("the toolbar popup kept closing");
  }

  errorLog(): Promise<unknown[]> {
    return this.inTabbyPage("error log", (p) => p.evaluate(() => chrome.storage.local.get("errorLog").then((r) => (r.errorLog ?? []) as unknown[])));
  }
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  assert.ok(existsSync(CHROME), `Google Chrome not found at ${CHROME}; set TABBY_CHROME_PATH`);
  const pkg = await packageRelease();
  const { startServers, MAPPED_HOSTS } = await import("../e2e/harness");
  const run = new Run();
  run.servers = await startServers();
  run.hosts = MAPPED_HOSTS;
  const NEW = pkg.version;
  const offText = "Focus tab limits are off. Configure them in Settings.";
  note(`Chrome ${CHROME}; updating ${OLD} -> ${NEW}; work folder ${run.work}`);
  try {
    note(run.install({ TABBY_VERSION: OLD }));
    await run.launch();
    run.id = await run.browser.installExtension(run.folder);
    await run.browser.newPage().then((p) => p.goto("https://example.com/").catch(() => {}));
    const before = await run.card("1-installed");
    assert.equal(before.version, OLD);
    const oldPopup = await run.popup("1-installed");
    assert.equal(oldPopup.manifest, OLD);
    note(`installed ${OLD}: popup "${oldPopup.text}"`);

    note(run.install({ TABBY_ZIP: pkg.zip }));
    const seconds = await run.waitForCard(NEW);
    note(`chrome://extensions shows ${NEW} after ${seconds}s, no click`);
    await run.card("2-live-update");
    const live = await run.popup("2-live-update");
    assert.deepEqual([live.manifest, live.workerBuild], [NEW, NEW], "the worker must run the new code after a live update");
    if (!FLAG_DEFAULTS.focusLimitEnabled) assert.equal(live.text, offText);
    assert.deepEqual(await run.errorLog(), []);

    run.install({ TABBY_VERSION: OLD });
    const dashboard = await run.browser.newPage();
    await dashboard.goto(`chrome-extension://${run.id}/dashboard.html`).catch(() => {});
    await run.waitForCard(OLD);
    await run.browser.close();
    rmSync(run.downloads, { recursive: true, force: true });
    note(run.install({ TABBY_ZIP: pkg.zip }));
    await run.launch();
    await sleep(3000);
    const restarted = await run.card("3-restart");
    assert.ok(restarted.listed && restarted.enabled, "Tabby must still be installed and on after the restart");
    const after = await run.popup("3-restart");
    assert.deepEqual([after.manifest, after.workerBuild], [NEW, NEW], "the worker must run the new code after an update and restart");
    if (!FLAG_DEFAULTS.focusLimitEnabled) assert.equal(after.text, offText);
    note(`after restart: ${NEW}, popup "${after.text}"`);

    assert.deepEqual(await run.errorLog(), []);
    assert.deepEqual(readdirSync(run.downloads), [], "Tabby writes nothing to Downloads on its own");
    await run.inTabbyPage("save error log", async (p) => {
      await p.click('[data-tab="settings"]');
      await p.click("#saveErrorLog");
      await p.waitForFunction(() => (document.querySelector("#errorLogStatus")?.textContent ?? "").includes("tabby_errors.json"), { timeout: 5000 });
    });
    const file = path.join(run.downloads, "tabby_errors.json");
    for (let i = 0; i < 20 && !existsSync(file); i++) await sleep(250);
    assert.ok(existsSync(file), "Save error log did not save tabby_errors.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual([saved.version, saved.errors], [NEW, []], "the saved log must show the new version and no errors");

    const details = await run.browser.newPage();
    await details.goto(`chrome://extensions/?id=${run.id}`);
    await sleep(1200);
    const at = await details.evaluate(`(() => { ${DEEP}; const row = deep("#allow-incognito"); if (!row || row.checked) return null; row.scrollIntoView({ block: "center" });
      const t = (row.shadowRoot && row.shadowRoot.querySelector("cr-toggle")) || row; const r = t.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`) as { x: number; y: number } | null;
    assert.ok(at, "Allow in Incognito switch not found (or already on)");
    await sleep(400);
    await details.mouse.click(at.x, at.y);
    await sleep(1500);
    await details.screenshot({ path: path.join(SHOTS, "4-incognito-allowed.png") });
    await details.close();
    await sleep(2000);
    const incognito = await run.inTabbyPage("incognito", (p) => p.evaluate(async () => {
      const allowed = await chrome.extension.isAllowedIncognitoAccess();
      const win = await chrome.windows.create({ incognito: true, url: "https://example.com/incognito" });
      if (!win) return { allowed, saved: [], restored: [] };
      await new Promise((r) => setTimeout(r, 2500));
      const saved = await chrome.runtime.sendMessage({ type: "save-session", name: "incognito" }) as { id?: string; windows?: { incognito: boolean; tabs: { url: string }[] }[] };
      await chrome.windows.remove(win.id!);
      await new Promise((r) => setTimeout(r, 1500));
      await chrome.runtime.sendMessage({ type: "restore-session", id: saved.id ?? "" });
      await new Promise((r) => setTimeout(r, 2500));
      const urls = (ws: { incognito: boolean; tabs?: { url?: string }[] }[]) => ws.filter((w) => w.incognito).map((w) => (w.tabs ?? []).map((t) => t.url ?? ""));
      return { allowed, saved: urls(saved.windows ?? []), restored: urls(await chrome.windows.getAll({ populate: true })) };
    }));
    assert.equal(incognito.allowed, true, "clicking Allow in Incognito must grant incognito access");
    assert.deepEqual(incognito.saved, [["https://example.com/incognito"]]);
    assert.deepEqual(incognito.restored, [["https://example.com/incognito"]], "restore must reopen the window as incognito");
    assert.deepEqual(await run.errorLog(), []);

    await run.browser.close();
    rmSync(run.work, { recursive: true, force: true });
    note(`PASS: ${OLD} -> ${NEW} live update (${seconds}s), restart update, error log, incognito restore`);
  } catch (e) {
    note(`FAIL: ${(e as Error).message}\n  work folder kept: ${run.work}\n  screenshots: ${SHOTS}`);
    await run.browser?.close().catch(() => {});
    process.exitCode = 1;
  } finally {
    await run.servers.close();
  }
}

await main();
