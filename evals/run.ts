// Runs the eval corpus through the real built extension in Chromium and compares with baseline.json.
//   bun run evals            score, fail on any regression against the baseline
//   bun run evals --update   accept the current results as the new baseline
// A regression is a case that passed in the baseline and fails now; it fails the run (and CI).
// A case that newly passes is reported so the baseline can be updated in the same PR.
//
// Every case goes through what a user would see, never a direct call into src/core:
//   grouping  open the URL in its own window, Organize, read the title of the tab group it landed in
//   dedupe    open both URLs in one window, remove duplicates, count the tabs left
//   focus     open the other tabs, then open (or navigate) the case's tab with limits on: was it closed?
//   schedule  set the hours, pin the worker's clock to the case's time, ask the worker if focus hours are on
//   saved     store a session, pick the filter on the dashboard, read the saved URLs it lists
// No network: every hostname fails to resolve, so tabs keep their URL on an error page. Chrome's
// http-to-https upgrade is off so "http" and "https" stay the user's input. Where a browser cannot
// produce a case's exact tab (audible, still loading, a URL Chrome refuses to open) the note says so.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page, type Worker } from "@playwright/test";
import { build } from "../scripts/build";
import { cases, type EvalCase } from "./cases";

interface Result { kind: EvalCase["kind"]; name: string; pass: boolean; got: unknown; expected: unknown; note?: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function evaluate(c: EvalCase, page: Page, worker: Worker): Promise<Result> {
  let got: unknown = null, expected: unknown, note: string | undefined;
  const setSettings = (s: object) => page.evaluate((s) => chrome.storage.local.set({ settings: s }), s);
  try {
    switch (c.kind) {
      case "grouping": {
        expected = c.expected;
        await setSettings({ groupingMode: c.mode, useSiteIcons: c.icons ?? false, focusLimitEnabled: false });
        const r = await page.evaluate(async (url) => {
          let win: chrome.windows.Window | undefined;
          try { win = await chrome.windows.create({ url, focused: false }); } catch (e) { return { opened: false, error: String(e) }; }
          const tab = win!.tabs![0]!;
          await new Promise((r) => setTimeout(r, 900));
          await chrome.runtime.sendMessage({ type: "organize", windowId: win!.id });
          const now = await chrome.tabs.get(tab.id!);
          const title = now.groupId >= 0 ? (await chrome.tabGroups.get(now.groupId)).title ?? "" : null;
          await chrome.windows.remove(win!.id!);
          return { opened: true, title };
        }, c.url);
        if (!r.opened) { note = `Chrome would not open this URL (${r.error}), so there is no tab to group`; got = null; }
        else got = r.title;
        break;
      }
      case "dedupe": {
        expected = c.same;
        await setSettings({ stripTracking: c.stripTracking ?? true, autoOrganize: false, focusLimitEnabled: false });
        got = await page.evaluate(async ({ a, b }) => {
          const win = await chrome.windows.create({ url: [a, b], focused: false });
          await new Promise((r) => setTimeout(r, 900));
          await chrome.runtime.sendMessage({ type: "dedupe", windowId: win!.id });
          const left = (await chrome.tabs.query({ windowId: win!.id })).length;
          await chrome.windows.remove(win!.id!);
          return left === 1;
        }, { a: c.a, b: c.b });
        break;
      }
      case "focus": {
        expected = c.expected;
        const others = c.others.map((t) => ({ url: t.url || t.pendingUrl || "", pinned: Boolean(t.pinned) }));
        if (c.others.some((t) => t.audible)) note = "the audible tab is opened as a plain tab (a browser cannot fake audio)";
        if (c.others.some((t) => !t.url && t.pendingUrl)) note = "the still-loading tab is opened at its destination";
        const base = { focusStart: "00:00", focusEnd: "00:00", focusDays: [0, 1, 2, 3, 4, 5, 6], focusDomains: c.domains, autoOrganize: false, dedupeOnNavigate: false };
        await setSettings({ ...base, focusLimitEnabled: false });
        const closed = await page.evaluate(async ({ others, url, prior, base }) => {
          const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
          const win = await chrome.windows.create({ focused: false });
          const blank = win!.tabs![0]!.id!;
          for (const t of others) await chrome.tabs.create({ windowId: win!.id, url: t.url, pinned: t.pinned, active: false });
          // A tab already on a page (prior known) is opened before the limit is on; a new tab after.
          const priorUrl = prior === undefined ? null : prior === null ? "https://neutral.example/" : `https://${prior}/`;
          const existing = priorUrl ? await chrome.tabs.create({ windowId: win!.id, url: priorUrl, active: false }) : null;
          await wait(700);
          await chrome.storage.local.set({ settings: { ...base, focusLimitEnabled: true } });
          await wait(200);
          const tab = existing ? await chrome.tabs.update(existing.id!, { url }) : await chrome.tabs.create({ windowId: win!.id, url, active: false });
          await wait(1200);
          const stillOpen = (await chrome.tabs.query({ windowId: win!.id })).some((t) => t.id === tab!.id);
          await chrome.storage.local.set({ settings: { ...base, focusLimitEnabled: false } });
          await chrome.windows.remove(win!.id!).catch(() => {});
          void blank;
          return !stillOpen;
        }, { others, url: c.tab.url, prior: c.prior, base });
        got = closed ? (c.expected ?? "closed") : null;
        break;
      }
      case "schedule": {
        expected = c.expected;
        await setSettings({ focusLimitEnabled: true, focusStart: c.start, focusEnd: c.end, focusDays: c.days });
        const at = new Date(...c.at).getTime();
        await worker.evaluate((at) => {
          const Real = (globalThis as any).__RealDate ?? Date;
          (globalThis as any).__RealDate = Real;
          (globalThis as any).Date = class extends Real { constructor(...a: any[]) { if (a.length) super(...(a as [])); else super(at); } static now() { return at; } };
        }, at);
        const status = await page.evaluate(() => chrome.runtime.sendMessage({ type: "focus-status" })) as { active?: boolean };
        await worker.evaluate(() => { (globalThis as any).Date = (globalThis as any).__RealDate; });
        got = Boolean(status.active);
        await setSettings({ focusLimitEnabled: false });
        break;
      }
      case "saved": {
        expected = c.expected;
        await page.evaluate((windows) => chrome.storage.local.set({ settings: {}, sessions: [{ id: "eval", name: "eval", createdAt: 1, windows }] }), c.windows);
        await page.reload();
        await page.locator('[data-tab="saved"]').click();
        await page.locator(`[data-saved-filter="${c.filter}"]`).click();
        await sleep(300);
        got = await page.locator("#savedList a").allTextContents();
        await page.evaluate(() => chrome.storage.local.set({ sessions: [] }));
        break;
      }
    }
  } catch (error) {
    got = `threw: ${(error as Error).message.split("\n")[0]}`;
    expected ??= "expected" in c ? c.expected : (c as { same?: unknown }).same;
  }
  return { kind: c.kind, name: c.name, pass: JSON.stringify(got) === JSON.stringify(expected), got, expected, ...(note ? { note } : {}) };
}

// Settings are per browser profile, so cases in one browser run one at a time. Shards run in separate
// browsers at once (TABBY_EVAL_SHARDS, default 4).
async function runShard(shard: EvalCase[], dist: string): Promise<Result[]> {
  const profile = mkdtempSync(path.join(os.tmpdir(), "tabby-evals-"));
  const context: BrowserContext = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: process.env.TABBY_HEADED !== "1",
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, "--no-first-run", "--no-default-browser-check",
      "--host-resolver-rules=MAP * ~NOTFOUND", "--no-proxy-server", "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable"]
  });
  try {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker");
    const id = new URL(worker.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/dashboard.html`);
    const results: Result[] = [];
    for (const c of shard) results.push(await evaluate(c, page, worker));
    return results;
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

async function runAll(): Promise<Result[]> {
  await build();
  const n = Math.max(1, Number(process.env.TABBY_EVAL_SHARDS) || 4);
  const shards = Array.from({ length: n }, (_, i) => cases.filter((_, j) => j % n === i));
  const done = await Promise.all(shards.map((shard) => runShard(shard, path.resolve("dist"))));
  const byKey = new Map(done.flat().map((r) => [`${r.kind}: ${r.name}`, r]));
  return cases.map((c) => byKey.get(`${c.kind}: ${c.name}`)!);
}

const root = path.resolve(import.meta.dir);
const baselinePath = path.join(root, "baseline.json");
const key = (r: { kind: string; name: string }) => `${r.kind}: ${r.name}`;

const names = new Set<string>();
for (const c of cases) {
  if (names.has(key(c))) throw new Error(`Duplicate eval case: ${key(c)}`);
  names.add(key(c));
}

const results = await runAll();
const baseline: Record<string, boolean> = (() => { try { return JSON.parse(readFileSync(baselinePath, "utf8")).cases; } catch { return {}; } })();

const kinds = [...new Set(results.map((r) => r.kind))];
console.log("Tabby evals\n");
for (const kind of kinds) {
  const of = results.filter((r) => r.kind === kind);
  const passed = of.filter((r) => r.pass).length;
  console.log(`  ${kind.padEnd(9)} ${String(passed).padStart(3)}/${of.length}  ${((100 * passed) / of.length).toFixed(0)}%`);
}
const total = results.filter((r) => r.pass).length;
console.log(`  ${"overall".padEnd(9)} ${String(total).padStart(3)}/${results.length}  ${((100 * total) / results.length).toFixed(1)}%\n`);

const regressions = results.filter((r) => !r.pass && baseline[key(r)] === true);
const improvements = results.filter((r) => r.pass && baseline[key(r)] === false);
const unbaselined = results.filter((r) => !(key(r) in baseline));
const knownGaps = results.filter((r) => !r.pass && baseline[key(r)] === false);

const show = (r: Result) => `    ${key(r)}\n      expected ${JSON.stringify(r.expected)}, got ${JSON.stringify(r.got)}${r.note ? `\n      note: ${r.note}` : ""}`;
if (knownGaps.length) console.log(`Known gaps (failing in the baseline too):\n${knownGaps.map(show).join("\n")}\n`);
if (improvements.length) console.log(`Improvements (now passing; run \`bun run evals --update\`):\n${improvements.map(show).join("\n")}\n`);
if (regressions.length) console.log(`REGRESSIONS (passed in the baseline, fail now):\n${regressions.map(show).join("\n")}\n`);

mkdirSync(path.resolve("work"), { recursive: true });
writeFileSync(path.resolve("work/evals.json"), JSON.stringify({ total: results.length, passed: total, results }, null, 2));

if (process.argv.includes("--update")) {
  writeFileSync(baselinePath, `${JSON.stringify({ note: "Per-case pass/fail accepted as the baseline. Regenerate with `bun run evals --update`.", cases: Object.fromEntries(results.map((r) => [key(r), r.pass])) }, null, 2)}\n`);
  console.log(`Baseline updated: ${total}/${results.length} passing.`);
} else {
  const newFailing = unbaselined.filter((r) => !r.pass);
  if (newFailing.length) console.log(`New cases failing (not in the baseline; fix them or accept with --update):\n${newFailing.map(show).join("\n")}\n`);
  if (regressions.length || newFailing.length) process.exit(1);
  console.log(regressions.length ? "" : "No regressions against the baseline.");
}
