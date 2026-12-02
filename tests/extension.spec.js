import { test, expect, chromium } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import http from "node:http";

const sourceExtensionPath = path.resolve(process.env.TABBY_EXTENSION_PATH || "extension");
let context, extensionId, server, origin, profilePath, extensionPath;
const claudeRequests = [];

// Stand-in for the Anthropic Messages API. Tab reading gets "Summary of <page title>";
// a question gets the page whose line mentions the port strike.
function fakeClaude(req, res) {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "*");
  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
  let body = "";
  req.on("data", (chunk) => body += chunk);
  req.on("end", () => {
    const request = JSON.parse(body);
    claudeRequests.push({ headers: req.headers, body: request });
    const user = request.messages[0].content;
    let text;
    if (request.system.startsWith("You help a person find")) {
      const n = /^\[(\d+)\][^\n]*Port strike/m.exec(user)?.[1];
      text = JSON.stringify({ answer: n ? "That's the port strike article." : "Nothing matches.", tabs: n ? [Number(n), 999] : [] });
    } else {
      const title = /^Title: (.*)$/m.exec(user)?.[1] || "untitled";
      text = `Here you go:\n{"gist": "Summary of ${title}", "kind": "article", "topics": ["fixtures"]}`;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "text", text }] }));
  });
}

async function rpc(type, extra = {}) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const response = await page.evaluate(([type, extra]) => chrome.runtime.sendMessage({ type, ...extra }), [type, extra]);
  await page.close();
  expect(response.ok, response.error).toBe(true);
  return response;
}

async function api(fn, arg) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const out = await page.evaluate(async ([fn, arg]) => {
    if (fn === "tabs") return chrome.tabs.query(arg);
    if (fn === "groups") return chrome.tabGroups.query(arg);
    if (fn === "windows") return chrome.windows.getAll({ populate:true, windowTypes:["normal"] });
    if (fn === "createWindow") return chrome.windows.create(arg);
    if (fn === "createTab") return chrome.tabs.create(arg);
    if (fn === "updateTab") return chrome.tabs.update(arg.id, arg.props);
    if (fn === "removeTabs") return chrome.tabs.remove(arg);
    if (fn === "storage") return chrome.storage.local.get(arg);
    if (fn === "setStorage") return chrome.storage.local.set(arg);
  }, [fn, arg]);
  await page.close(); return out;
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url?.startsWith("/v1/messages")) return fakeClaude(req, res);
    const file = req.url?.startsWith("/links") ? "links.html" : req.url?.startsWith("/audio") ? "audio.html" : req.url?.startsWith("/b") ? "b.html" : "a.html";
    res.writeHead(200, { "content-type":"text/html" }); res.end(fs.readFileSync(path.resolve("tests/fixtures", file)));
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  profilePath = fs.mkdtempSync(path.resolve("work/e2e-profile-"));
  // Headless Chromium cannot answer the "read all pages" permission prompt, so the test copy asks for it at install.
  extensionPath = fs.mkdtempSync(path.resolve("work/e2e-extension-"));
  fs.cpSync(sourceExtensionPath, extensionPath, { recursive:true });
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionPath, "manifest.json"), "utf8"));
  manifest.host_permissions = manifest.optional_host_permissions; delete manifest.optional_host_permissions;
  fs.writeFileSync(path.join(extensionPath, "manifest.json"), JSON.stringify(manifest));
  context = await chromium.launchPersistentContext(profilePath, {
    // New headless mode (channel "chromium") loads MV3 extensions without opening windows; TABBY_HEADED=1 to watch.
    channel: "chromium", headless: process.env.TABBY_HEADED !== "1",
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, "--no-first-run", "--no-default-browser-check"]
  });
  let workers = context.serviceWorkers();
  if (!workers.length) workers = [await context.waitForEvent("serviceworker")];
  extensionId = new URL(workers[0].url()).host;
});

test.afterAll(async () => { await context?.close(); await new Promise((resolve) => server.close(resolve)); if (profilePath) fs.rmSync(profilePath, { recursive:true, force:true }); if (extensionPath) fs.rmSync(extensionPath, { recursive:true, force:true }); });

test("popup and dashboard render as real extension pages", async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.getByRole("heading", { name:"Tabby" })).toBeVisible();
  await expect(page.locator("button")).toHaveText(["Organize", "Sessions", "Settings"]);
  await expect(page.getByRole("searchbox")).toHaveCount(0); // the ask box belongs to the Tabs list feature, off by default
  await expect(page.getByText("A calmer browser")).toHaveCount(0);
  await expect(page.locator("#focusStatus")).toHaveText("Focus hours are active: up to 3 tabs per limited domain across all windows.");
  const opened = context.waitForEvent("page"); await page.getByRole("button", { name:"Settings" }).click();
  const settingsPage = await opened; await expect(settingsPage.locator("#settings")).toBeVisible(); await settingsPage.close();
  await expect.poll(() => page.isClosed()).toBe(true); // popup closes itself after opening a page
  const dash = await context.newPage(); await dash.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await expect(dash.locator("[data-tab]:visible")).toHaveText(["Sessions", "Saved", "Settings"]); // Tabs list is off by default
  await dash.goto(`chrome-extension://${extensionId}/dashboard.html#settings`);
  await expect(dash.locator("#tabFeaturesEnabled")).not.toBeChecked();
  await expect(dash.locator("#tabReadingEnabled")).toBeHidden();
  await expect(dash.locator("#sessions")).toBeVisible();
  await dash.screenshot({ path:"work/dashboard.png", fullPage:true });
  await dash.close();
});

test("groups existing and newly opened tabs by domain and sorts group titles", async () => {
  const p1 = await context.newPage(); await p1.goto(`${origin}/a`);
  const p2 = await context.newPage(); await p2.goto("https://example.com/?e2e=1");
  const p3 = await context.newPage(); await p3.goto("https://www.iana.org/domains/reserved");
  const tabs = await api("tabs", {}); const target = tabs.find((t) => t.url === `${origin}/a`).windowId;
  const iconTab = await api("createTab", { windowId:target, url:"https://x.com/?tabby-icon-test=1", active:false });
  await expect.poll(async () => (await api("tabs", { windowId:target })).find((tab) => tab.id === iconTab.id)?.url).toContain("x.com/");
  const result = await rpc("organize", { windowId:target }); expect(result.groups).toBeGreaterThanOrEqual(3);
  const groups = await api("groups", { windowId:target });
  const titles = groups.map((g) => g.title); expect(titles).toEqual([...titles].sort((a,b) => a.localeCompare(b)));
  expect(titles).toContain("example.com"); expect(titles).toContain("iana.org"); expect(titles).toContain("127.0.0.1");
  expect(titles).toContain("𝕏"); expect(titles).not.toContain("x.com");
  const orderedTabs = await api("tabs", { windowId:target }); const titleByGroup = new Map(groups.map((g) => [g.id, g.title]));
  const groupOrder = [...new Set(orderedTabs.filter((t) => t.groupId >= 0).map((t) => titleByGroup.get(t.groupId)))];
  expect(groupOrder).toEqual([...groupOrder].sort((a,b) => a.localeCompare(b)));
  const fresh = await context.newPage(); await fresh.goto(`${origin}/b`); await fresh.waitForTimeout(1200);
  const freshTab = (await api("tabs", {})).find((t) => t.url === `${origin}/b`); expect(freshTab.groupId).toBeGreaterThanOrEqual(0);
});

test("deduplicates canonical URLs but protects pinned tabs", async () => {
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await control.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, autoOrganize:false, dedupeOnNavigate:false } }); }); await control.close();
  const a = await context.newPage(); await a.goto(`${origin}/a?utm_source=one#x`);
  const b = await context.newPage(); await b.goto(`${origin}/a#y`);
  const tabs = await api("tabs", {}); const ta = tabs.find((t) => t.url.includes("utm_source=one")); const tb = tabs.find((t) => t.url.endsWith("/a#y"));
  await api("updateTab", { id:ta.id, props:{ pinned:true } });
  const result = await rpc("dedupe", { windowId:ta.windowId }); expect(result.removed).toBeGreaterThanOrEqual(1);
  const after = await api("tabs", { windowId:ta.windowId }); expect(after.some((t) => t.id === ta.id && t.pinned)).toBe(true); expect(after.some((t) => t.id === tb.id)).toBe(false);
});

test("protects a genuinely audible duplicate tab", async () => {
  test.skip(process.env.TABBY_HEADED !== "1", "Headless Chromium has no audio output, so tabs never report audible; run with TABBY_HEADED=1.");
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await control.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, autoOrganize:false, dedupeOnNavigate:false, protectAudible:true } }); }); await control.close();
  const audible = await context.newPage(); await audible.goto(`${origin}/audio`); await audible.getByRole("button", { name:"Play test tone" }).click();
  let audibleTab;
  await expect.poll(async () => { audibleTab = (await api("tabs", {})).find((t) => t.url === `${origin}/audio` && t.audible); return Boolean(audibleTab); }, { timeout:8000 }).toBe(true);
  const duplicate = await context.newPage(); await duplicate.goto(`${origin}/audio`);
  const duplicateTab = (await api("tabs", {})).find((t) => t.url === `${origin}/audio` && !t.audible);
  const result = await rpc("dedupe", { windowId:audibleTab.windowId }); expect(result.removed).toBe(1);
  const after = await api("tabs", { windowId:audibleTab.windowId }); expect(after.some((t) => t.id === audibleTab.id && t.audible)).toBe(true); expect(after.some((t) => t.id === duplicateTab.id)).toBe(false);
});

test("Chrome assigns the organize and save-session keyboard shortcuts", async () => {
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const commands = await page.evaluate(() => chrome.commands.getAll());
  const keys = Object.fromEntries(commands.map((c) => [c.name, c.shortcut]));
  const mac = process.platform === "darwin";
  expect(keys["save-session"]).toBe(mac ? "⇧⌘S" : "Ctrl+Shift+S");
  expect(keys["organize-tabs"]).toBe(mac ? "⇧⌘X" : "Ctrl+Shift+X");
  expect(keys["next-tab"]).toBe(mac ? "⌃⇧→" : "Alt+Shift+Right");
  expect(keys["previous-tab"]).toBe(mac ? "⌃⇧←" : "Alt+Shift+Left");
  await page.close();
});

test("Saved tab lists each URL once, alphabetically, filterable by incognito", async () => {
  await api("setStorage", { sessions: [
    { id:"s-a", name:"A", createdAt:1, windows:[{ incognito:true, tabs:[{ url:"https://zeta.example/p?utm_source=x" }, { url:"https://alpha.example/" }] }] },
    { id:"s-b", name:"B", createdAt:2, windows:[{ tabs:[{ url:"https://zeta.example/p" }, { url:"https://mid.example/" }] }] }
  ] });
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html#saved`);
  const urls = () => page.locator("#savedList a").allTextContents();
  await expect(page.locator("#savedCount")).toHaveText("3 URLs");
  expect(await urls()).toEqual(["https://alpha.example/", "https://mid.example/", "https://zeta.example/p"]);
  await page.getByRole("button", { name:"Incognito" }).click();
  await expect.poll(urls).toEqual(["https://alpha.example/", "https://zeta.example/p"]);
  await page.getByRole("button", { name:"Regular" }).click();
  await expect.poll(urls).toEqual(["https://mid.example/"]);
  await expect(page.locator("#savedList .badge")).toHaveCount(0);
  const ready = page.waitForEvent("download"); await page.locator("#exportSavedCsv").click(); const download = await ready;
  expect(download.suggestedFilename()).toMatch(/^tabby-saved-regular-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(fs.readFileSync(await download.path(), "utf8").split("\n")).toEqual(["url,title,incognito,regular", "https://mid.example/,https://mid.example/,false,true"]);
  await page.close();
});

test("organizing a background window keeps its tabs in that window", async () => {
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const result = await page.evaluate(async (origin) => {
    const background = await chrome.windows.create({ url: [`${origin}/a?bgwin=1`, `${origin}/b?bgwin=2`], focused: false });
    const front = await chrome.windows.create({ url: "about:blank", focused: true });
    await new Promise((r) => setTimeout(r, 800));
    await chrome.runtime.sendMessage({ type: "organize", windowId: background.id });
    const tabs = await chrome.tabs.query({});
    const moved = tabs.filter((t) => t.url.includes("bgwin=") && t.windowId !== background.id).length;
    await chrome.windows.remove(front.id); await chrome.windows.remove(background.id).catch(() => {});
    return { moved };
  }, origin);
  await page.close();
  expect(result.moved).toBe(0);
});

test("saves and restores sessions", async () => {
  const seed = await context.newPage(); await seed.goto(`${origin}/a?session=1`);
  await rpc("save-session", { name:"E2E Session" });
  const stored = await api("storage", ["sessions"]); expect(stored.sessions[0].name).toBe("E2E Session");
  const before = (await api("windows")).length; const restored = await rpc("restore-session", { id:stored.sessions[0].id }); expect(restored.windows).toBeGreaterThan(0);
  expect((await api("windows")).length).toBeGreaterThan(before);
});

test("sessions list nests windows and URLs and restores one window in its saved mode", async () => {
  const session = { id:"nested-1", name:"Nested", createdAt:Date.now(), windows:[
    { incognito:false, tabs:[{ url:`${origin}/a?nested=1`, title:"Nested A" }, { url:`${origin}/b?nested=2`, title:"Nested B" }] },
    { incognito:true, tabs:[{ url:`${origin}/a?nested=3`, title:"Secret" }] }
  ] };
  await api("setStorage", { sessions:[session] });
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`); await page.getByRole("button", { name:"Sessions" }).click();
  const card = page.locator("details.session").first();
  await expect(card.locator("summary").first()).toContainText("2 windows · 3 tabs");
  await expect(card.getByText(`${origin}/a?nested=1`)).toBeHidden();
  await card.locator("summary").first().click();
  const win1 = card.locator("details.window").nth(0), win2 = card.locator("details.window").nth(1);
  await expect(win2).toContainText("Incognito");
  await win1.locator("summary").click(); await expect(win1.getByText(`${origin}/a?nested=1`)).toBeVisible(); await expect(win1.getByText(`${origin}/b?nested=2`)).toBeVisible(); await expect(win1.getByText("Nested A")).toHaveCount(0);
  const before = (await api("windows")).length;
  await win1.getByRole("button", { name:"Open" }).click();
  await expect.poll(async () => (await api("windows")).length).toBe(before + 1);
  await expect(win1.getByText(`${origin}/a?nested=1`)).toBeVisible(); // expansion survives re-render
  await win2.getByRole("button", { name:"Open" }).click();
  await expect(page.locator("#sessionStatus")).toContainText("Allow Tabby in Incognito");
  expect((await api("windows")).length).toBe(before + 1);
  await page.close();
});

test("exports sessions to a real CSV download; there is no JSON export", async () => {
  await rpc("save-session", { name:'Export, "Session"' });
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`); await page.getByRole("button", { name:"Sessions" }).click();
  await expect(page.getByRole("button", { name:"Export JSON" })).toHaveCount(0);
  const csvReady = page.waitForEvent("download"); await page.getByRole("button", { name:"Export CSV" }).click(); const csvDownload = await csvReady;
  expect(csvDownload.suggestedFilename()).toMatch(/^tabby-sessions-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = fs.readFileSync(await csvDownload.path(), "utf8"); expect(csv).toContain("session_id,session_name,created_at"); expect(csv).toContain('"Export, ""Session"""');
  await page.close();
});

test("collapses inactive groups and expands active group", async () => {
  const page = await context.newPage(); await page.goto(`${origin}/b?inactive=1`); const tabs = await api("tabs", {}); const tab = tabs.find((t) => t.url.includes("inactive=1"));
  await rpc("organize", { windowId:tab.windowId });
  const ext = await context.newPage(); await ext.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await ext.evaluate(() => chrome.storage.local.set({ settings:{ autoOrganize:false, groupingMode:"domain", collapseInactive:true, inactiveMinutes:0, dedupeOnNavigate:false, protectPinned:true, protectAudible:true, stripTracking:true } }));
  await ext.bringToFront(); const result = await rpc("collapse"); expect(result.collapsed).toBeGreaterThanOrEqual(1);
  const groups = await api("groups", { windowId:tab.windowId }); expect(groups.some((g) => g.collapsed)).toBe(true); await ext.close();
});

test("collapses the group just left and expands the group entered", async () => {
  const first = await context.newPage(); await first.goto("https://example.com/?leave-group=1");
  const second = await context.newPage(); await second.goto("https://www.iana.org/domains/reserved?enter-group=1");
  const tabs = await api("tabs", {}); const a = tabs.find((t) => t.url.includes("leave-group=1")); const b = tabs.find((t) => t.url.includes("enter-group=1"));
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await control.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, autoOrganize:false, collapseOnLeave:true, collapseInactive:false } }); });
  await rpc("organize", { windowId:a.windowId });
  const grouped = await api("tabs", { windowId:a.windowId }); const ga = grouped.find((t) => t.id === a.id).groupId; const gb = grouped.find((t) => t.id === b.id).groupId;
  await control.evaluate((id) => chrome.tabs.update(id, { active:true }), a.id); await first.waitForTimeout(250);
  await control.evaluate((id) => chrome.tabs.update(id, { active:true }), b.id);
  await first.waitForTimeout(650);
  await expect.poll(async () => { const groups = await control.evaluate((windowId) => chrome.tabGroups.query({ windowId }), a.windowId); return [groups.find((g) => g.id === ga)?.collapsed, groups.find((g) => g.id === gb)?.collapsed]; }).toEqual([true, false]);
  await control.close();
});

test("next and previous tab step into collapsed groups and wrap around", async () => {
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await control.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, autoOrganize:false, collapseOnLeave:true, collapseInactive:false } }); });
  const local = origin.replace("127.0.0.1", "localhost");
  const win = await control.evaluate((urls) => chrome.windows.create({ url:urls, focused:false }), [`${origin}/a?cycle=1`, `${local}/b?cycle=2`]);
  await expect.poll(async () => (await control.evaluate((windowId) => chrome.tabs.query({ windowId }), win.id)).every((t) => t.status === "complete")).toBe(true);
  const send = (message) => control.evaluate((m) => chrome.runtime.sendMessage(m), message);
  expect((await send({ type:"organize", windowId:win.id })).ok).toBe(true);
  const strip = async () => {
    const [tabs, groups] = await control.evaluate(async (windowId) => [await chrome.tabs.query({ windowId }), await chrome.tabGroups.query({ windowId })], win.id);
    const collapsed = new Set(groups.filter((g) => g.collapsed).map((g) => g.id));
    return tabs.sort((x, y) => x.index - y.index).map((t) => `${new URL(t.url).hostname}${t.active ? "*" : ""}${collapsed.has(t.groupId) ? "-" : ""}`);
  };
  const [a, b] = (await control.evaluate((windowId) => chrome.tabs.query({ windowId }), win.id)).sort((x, y) => x.index - y.index);
  expect(a.groupId).not.toBe(b.groupId);
  await control.evaluate((id) => chrome.tabs.update(id, { active:true }), a.id);
  await control.evaluate((groupId) => chrome.tabGroups.update(groupId, { collapsed:true }), b.groupId);
  await expect.poll(strip).toEqual(["127.0.0.1*", "localhost-"]);
  expect((await send({ type:"cycle-tab", windowId:win.id, step:1 })).activated).toBe(b.id);
  await expect.poll(strip).toEqual(["127.0.0.1-", "localhost*"]);
  expect((await send({ type:"cycle-tab", windowId:win.id, step:1 })).activated).toBe(a.id);
  await expect.poll(strip).toEqual(["127.0.0.1*", "localhost-"]);
  expect((await send({ type:"cycle-tab", windowId:win.id, step:-1 })).activated).toBe(b.id);
  await expect.poll(strip).toEqual(["127.0.0.1-", "localhost*"]);
  await control.evaluate((id) => chrome.windows.remove(id), win.id); await control.close();
});

test("merges normal windows while preserving pinned state", async () => {
  const wins = await api("windows"); const target = wins[0].id;
  await api("createTab", { windowId:target, url:`${origin}/a?merge-target=1`, active:false });
  const made = await api("createWindow", { url:[`${origin}/a?merge=1`, `${origin}/b?merge=2`] });
  const sourceTabs = await api("tabs", { windowId:made.id }); await api("updateTab", { id:sourceTabs[0].id, props:{ pinned:true } });
  const result = await rpc("merge", { windowId:target }); expect(result.windows).toBeGreaterThanOrEqual(1); expect(result.moved).toBeGreaterThanOrEqual(2);
  const after = await api("tabs", { windowId:target }); expect(after.some((t) => t.url.includes("merge=1") && t.pinned)).toBe(true); expect(after.some((t) => t.url.includes("merge=2"))).toBe(true);
  const mergedDomainTabs = after.filter((t) => t.url?.includes("merge-target=1") || t.url?.includes("merge=1") || t.url?.includes("merge=2"));
  const unpinnedMergedDomainTabs = mergedDomainTabs.filter((t) => !t.pinned); expect(new Set(unpinnedMergedDomainTabs.map((t) => t.groupId)).size).toBe(1);
  const groups = await api("groups", { windowId:target }); expect(groups.filter((g) => g.title === "127.0.0.1")).toHaveLength(1);
});

test("organize survives arbitrary tab-strip layouts and concurrent tab changes", async () => {
  const port = new URL(origin).port;
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const errors = await page.evaluate(async (port) => {
    const hosts = ["127.0.0.1", "localhost", "a.localhost", "b.localhost", "c.localhost"];
    let seed = 7; const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const send = (msg) => chrome.runtime.sendMessage(msg);
    const errors = [];
    for (let round = 0; round < 30; round++) {
      const count = 4 + rand(8);
      const urls = Array.from({ length: count }, (_, i) => rand(5) === 0 ? "about:blank" : `http://${hosts[rand(hosts.length)]}:${port}/a?r=${round}&i=${i}`);
      const win = await chrome.windows.create({ url: urls, focused: false });
      const tabs = await chrome.tabs.query({ windowId: win.id });
      for (const tab of tabs) if (rand(6) === 0) await chrome.tabs.update(tab.id, { pinned: true });
      const loose = (await chrome.tabs.query({ windowId: win.id, pinned: false })).map((t) => t.id);
      for (let g = 0; g < 2 && loose.length > 1; g++) {
        const pick = loose.splice(rand(loose.length), 1 + rand(2));
        const gid = await chrome.tabs.group({ tabIds: pick, createProperties: { windowId: win.id } });
        await chrome.tabGroups.update(gid, { title: ["Work", "zzz", "Alpha"][rand(3)] });
      }
      const concurrent = round % 2 === 1;
      const runs = [send({ type: "organize", windowId: win.id })];
      if (concurrent) {
        const victims = (await chrome.tabs.query({ windowId: win.id, pinned: false })).slice(0, 2).map((t) => t.id);
        runs.push(new Promise((r) => setTimeout(r, rand(20))).then(() => chrome.tabs.remove(victims)).then(() => ({ ok: true })));
        runs.push(send({ type: "organize", windowId: win.id }));
      }
      for (const r of await Promise.all(runs)) if (!r.ok) errors.push(`round ${round}: ${r.error}`);
      await chrome.windows.remove(win.id).catch(() => {});
    }
    return errors;
  }, port);
  await page.close();
  expect(errors).toEqual([]);
});

test("unexpected errors are written to tabby_errors.json; user-facing ones are not", async () => {
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const result = await page.evaluate(async () => {
    const created = new Promise((resolve) => chrome.downloads.onCreated.addListener(function on(item) {
      if (!item.url.startsWith("data:application/json")) return;
      chrome.downloads.onCreated.removeListener(on); resolve(item);
    }));
    await chrome.runtime.sendMessage({ type: "restore-session", id: "missing" }); // user-facing: not logged
    await chrome.runtime.sendMessage({ type: "no-such-action" });
    await chrome.runtime.sendMessage({ type: "no-such-action" });
    const item = await created;
    const json = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(item.url.split(",")[1]), (c) => c.charCodeAt(0))));
    await new Promise((r) => setTimeout(r, 1500));
    return { json, erased: (await chrome.downloads.search({ id: item.id })).length === 0 };
  });
  await page.close();
  const unknown = result.json.errors.find((e) => e.message === "Unknown action: no-such-action");
  expect(unknown).toMatchObject({ source: "action:no-such-action", count: 2 });
  expect(result.json.errors.some((e) => e.message === "Session not found")).toBe(false);
  expect(result.json.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(result.erased).toBe(true);
  const stored = await api("storage", "errorLog"); expect(stored.errorLog.some((e) => e.message === "Unknown action: no-such-action")).toBe(true);
});

test("settings persist through the real dashboard UI", async () => {
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`); await page.getByRole("button", { name:"Settings" }).click();
  const mode = page.locator('[data-setting="groupingMode"]'); await mode.selectOption("subdomain"); await expect(page.getByText("Saved.")).toBeVisible();
  const stored = await api("storage", "settings"); expect(stored.settings.groupingMode).toBe("subdomain"); await page.close();
});

test("Organize Now merges, deduplicates, groups, and evaluates inactive collapse", async () => {
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await control.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, autoOrganize:false, dedupeOnNavigate:false, collapseInactive:true, inactiveMinutes:0 } }); });
  const one = await context.newPage(); await one.goto(`${origin}/a?quick=1&utm_source=first`);
  const two = await context.newPage(); await two.goto(`${origin}/a?quick=1#copy`);
  const target = (await api("tabs", {})).find((t) => t.url.includes("quick=1&utm_source=first")).windowId;
  await api("createWindow", { url:[`${origin}/b?quick-window=1`, "https://example.com/?quick-window=2"] });
  const result = await rpc("organize-all", { windowId:target });
  expect(result.windows).toBeGreaterThanOrEqual(1); expect(result.moved).toBeGreaterThanOrEqual(2); expect(result.removed).toBeGreaterThanOrEqual(1); expect(result.groups).toBeGreaterThanOrEqual(1); expect(result.collapsed).toBeGreaterThanOrEqual(0);
  const after = await api("tabs", { windowId:target }); expect(after.filter((t) => t.url?.includes("quick=1"))).toHaveLength(1); expect(after.some((t) => t.url?.includes("quick-window=1") && t.groupId >= 0)).toBe(true);
  await control.close();
});

test("focus schedule boundaries execute in the real extension browser context", async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const results = await page.evaluate(async () => {
    const { isFocusScheduleActive } = await import(chrome.runtime.getURL("core.js"));
    return [
      isFocusScheduleActive(new Date(2026, 9, 26, 8, 59), "09:00", "17:00", [1]),
      isFocusScheduleActive(new Date(2026, 9, 26, 9, 0), "09:00", "17:00", [1]),
      isFocusScheduleActive(new Date(2026, 9, 26, 17, 0), "09:00", "17:00", [1]),
      isFocusScheduleActive(new Date(2026, 9, 26, 22, 0), "22:00", "06:00", [1]),
      isFocusScheduleActive(new Date(2026, 9, 27, 5, 59), "22:00", "06:00", [1]),
      isFocusScheduleActive(new Date(2026, 9, 27, 6, 0), "22:00", "06:00", [1])
    ];
  });
  expect(results).toEqual([false, true, false, true, true, false]);
  await page.close();
});

test("a fourth tab on a limited domain closes, counting pinned tabs, across windows and bursts", async () => {
  const control = await context.newPage();
  await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const priorTabs = await control.evaluate(() => chrome.tabs.query({}));
  const localIds = priorTabs.filter((tab) => tab.url?.startsWith(origin)).map((tab) => tab.id);
  if (localIds.length) await control.evaluate((ids) => chrome.tabs.remove(ids), localIds);
  await control.evaluate(async () => {
    const { settings = {} } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings:{ ...settings, focusLimitEnabled:true, focusStart:"00:00", focusEnd:"00:00", focusDays:[0,1,2,3,4,5,6], focusDomains:["127.0.0.1"], autoOrganize:false, dedupeOnNavigate:false, protectPinned:true, protectAudible:true } });
  });
  const localTabs = async () => (await api("tabs", {})).filter((tab) => (tab.pendingUrl || tab.url)?.startsWith(origin));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

  // A blank tab opened before the domain fills up; it navigates there later.
  const blank = await api("createTab", { url:"about:blank", active:false });
  const pinned = await api("createTab", { windowId:blank.windowId, url:`${origin}/a?focus=1`, active:false, pinned:true });
  const second = await api("createTab", { windowId:blank.windowId, url:`${origin}/a?focus=2`, active:false });
  const otherWindow = await api("createWindow", { url:`${origin}/a?focus=3`, focused:false });
  expect(otherWindow.id).not.toBe(blank.windowId);
  await settle();
  expect((await localTabs()).length).toBe(3);

  const fourth = await api("createTab", { windowId:blank.windowId, url:`${origin}/a?focus=4`, active:false });
  await expect.poll(async () => (await api("tabs", {})).some((tab) => tab.id === fourth.id)).toBe(false);
  expect((await localTabs()).map((tab) => tab.id).sort()).toEqual([pinned.id, second.id, otherWindow.tabs[0].id].sort());

  // Browsing inside a tab already on the domain is not a new tab.
  await api("updateTab", { id:second.id, props:{ url:`${origin}/b?focus=2b` } });
  await expect.poll(async () => (await api("tabs", {})).find((tab) => tab.id === second.id)?.url).toBe(`${origin}/b?focus=2b`);

  // An existing tab entering the domain from elsewhere is a fourth tab.
  await api("updateTab", { id:blank.id, props:{ url:`${origin}/a?focus=blank` } });
  await expect.poll(async () => (await api("tabs", {})).some((tab) => tab.id === blank.id)).toBe(false);

  // Several tabs opened at once, before any has loaded, all close.
  await control.evaluate((o) => Promise.all([1, 2, 3].map((i) => chrome.tabs.create({ url:`${o}/a?burst=${i}`, active:false }))), origin);
  await settle();
  expect((await localTabs()).length).toBe(3);

  // A tab that closes frees a slot.
  await api("removeTabs", second.id);
  const replacement = await api("createTab", { url:`${origin}/a?focus=replacement`, active:false });
  await settle();
  expect((await api("tabs", {})).some((tab) => tab.id === replacement.id)).toBe(true);

  await control.evaluate(async () => {
    const { settings = {} } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings:{ ...settings, focusDays:[] } });
  });
  const outside = await api("createTab", { url:`${origin}/b?focus=outside`, active:false });
  await settle();
  expect((await api("tabs", {})).find((tab) => tab.id === outside.id)?.url).toBe(`${origin}/b?focus=outside`);
  await control.close();
});

test("focus settings persist through the dashboard controls", async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await page.getByRole("button", { name:"Settings" }).click();
  await page.locator('[data-setting="focusLimitEnabled"]').check();
  await page.locator('[data-setting="focusStart"]').fill("08:30");
  await page.locator('[data-setting="focusStart"]').dispatchEvent("change");
  await page.locator('[data-setting="focusDomains"]').fill("www.reddit.com\nyoutube.com");
  await page.locator('[data-setting="focusDomains"]').dispatchEvent("change");
  const stored = await page.evaluate(() => chrome.storage.local.get("settings"));
  expect(stored.settings.focusLimitEnabled).toBe(true);
  expect(stored.settings.focusStart).toBe("08:30");
  expect(stored.settings.focusDomains).toEqual(["reddit.com", "youtube.com"]);
  await page.close();
});

test("updating over an enabled 9-5 weekday schedule makes it all day, and a 4th tab closes", async () => {
  // Mirrors a real update: old version installed with saved settings, folder replaced, Chrome restarted.
  const work = fs.mkdtempSync(path.resolve("work/upgrade-"));
  const extDir = path.join(work, "ext"); fs.cpSync(extensionPath, extDir, { recursive: true });
  const manifestPath = path.join(extDir, "manifest.json"); const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const launch = () => chromium.launchPersistentContext(path.join(work, "profile"), {
    channel: "chromium", headless: process.env.TABBY_HEADED !== "1",
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`, "--no-first-run", "--no-default-browser-check"]
  });
  const idOf = async (ctx) => new URL((ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker")).url()).host;
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: "2.0.0" }));
  let ctx = await launch(); let id = await idOf(ctx);
  let page = await ctx.newPage(); await page.goto(`chrome-extension://${id}/dashboard.html`);
  // Storage as a pre-2.1.1 install leaves it: user's settings saved, no migration marker.
  await page.evaluate(async (o) => {
    await chrome.storage.local.remove("migrations");
    await chrome.storage.local.set({ settings: { focusLimitEnabled: true, focusStart: "09:00", focusEnd: "17:00", focusDays: [1, 2, 3, 4, 5], focusDomains: [o], dedupeOnNavigate: false } });
  }, new URL(origin).hostname);
  await ctx.close();
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  ctx = await launch(); id = await idOf(ctx);
  page = await ctx.newPage(); await page.goto(`chrome-extension://${id}/dashboard.html`);
  await expect.poll(async () => { const { settings } = await page.evaluate(() => chrome.storage.local.get("settings")); return [settings.focusLimitEnabled, settings.focusStart, settings.focusEnd, settings.focusDays.length]; }, { timeout: 10000 })
    .toEqual([true, "00:00", "00:00", 7]);
  // Opened through the tabs API: a Playwright goto on a tab Tabby closes mid-load can throw past .catch.
  for (let i = 1; i <= 4; i++) { await page.evaluate((url) => chrome.tabs.create({ url, active:false }), `${origin}/a?upgrade=${i}`); await page.waitForTimeout(300); }
  await expect.poll(async () => (await page.evaluate(() => chrome.tabs.query({}))).filter((t) => t.url.startsWith(origin)).length).toBe(3);
  const popup = await ctx.newPage(); await popup.goto(`chrome-extension://${id}/popup.html`);
  await expect(popup.locator("#focusStatus")).toContainText("Focus hours are active");
  await ctx.close(); fs.rmSync(work, { recursive: true, force: true });
});

async function limitLocalhost(control) {
  const localIds = (await control.evaluate(() => chrome.tabs.query({}))).filter((tab) => (tab.pendingUrl || tab.url)?.startsWith(origin)).map((tab) => tab.id);
  if (localIds.length) await control.evaluate((ids) => chrome.tabs.remove(ids), localIds);
  await control.evaluate(async () => {
    const { settings = {} } = await chrome.storage.local.get("settings");
    await chrome.storage.local.set({ settings:{ ...settings, focusLimitEnabled:true, focusStart:"00:00", focusEnd:"00:00", focusDays:[0,1,2,3,4,5,6], focusDomains:["127.0.0.1"], autoOrganize:true, dedupeOnNavigate:true } });
  });
}
const localCount = async (control) => (await control.evaluate(() => chrome.tabs.query({}))).filter((tab) => (tab.pendingUrl || tab.url)?.startsWith(origin)).length;

test("Cmd/Ctrl-clicking links from a limited site opens at most 3 tabs on it", async () => {
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await limitLocalhost(control);
  const home = await context.newPage(); await home.goto(`${origin}/links`);
  for (const name of ["one", "two", "three", "four", "five"]) await home.getByText(name, { exact:true }).click({ modifiers:[process.platform === "darwin" ? "Meta" : "Control"] });
  await home.waitForTimeout(2500);
  expect(await localCount(control)).toBe(3);
  await home.close(); await control.close();
});

test("the limit still holds for tabs open before Tabby reloaded itself", async () => {
  // A reload (self-update) or browser restart empties chrome.storage.session, where Tabby tracks each tab's domain.
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await limitLocalhost(control);
  const elsewhere = `${origin.replace("127.0.0.1", "localhost")}/b?pre=0`;
  const blank = await context.newPage(); await blank.goto(elsewhere);
  for (let i = 1; i <= 3; i++) { const t = await context.newPage(); await t.goto(`${origin}/a?pre=${i}`); }
  await blank.waitForTimeout(1000);
  const blankId = (await control.evaluate(() => chrome.tabs.query({}))).find((tab) => tab.url === elsewhere).id;
  await control.evaluate(() => chrome.storage.session.clear());
  const cdp = await context.newCDPSession(control); await cdp.send("ServiceWorker.enable"); await cdp.send("ServiceWorker.stopAllWorkers");
  await expect.poll(() => control.evaluate(() => chrome.runtime.sendMessage({ type:"focus-status" }).then((r) => r.ok, () => false))).toBe(true);
  await expect.poll(() => control.evaluate(async () => Object.keys((await chrome.storage.session.get("focusTabDomains")).focusTabDomains || {}).length)).toBeGreaterThan(0);
  await control.evaluate(([id, url]) => chrome.tabs.update(id, { url }), [blankId, `${origin}/a?pre=4`]);
  await expect.poll(async () => (await control.evaluate(() => chrome.tabs.query({}))).some((tab) => tab.id === blankId), { timeout:5000 }).toBe(false);
  expect(await localCount(control)).toBe(3);
  await control.close();
});

test("with default settings, switching tabs collapses the group left and expands the group entered", async () => {
  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await control.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, autoOrganize:true, dedupeOnNavigate:true, collapseOnLeave:true, focusLimitEnabled:false } }); });
  const local = origin.replace("127.0.0.1", "localhost");
  const x = await context.newPage(); await x.goto(`${origin}/a?site=x`);
  const yt = await context.newPage(); await yt.goto(`${local}/b?site=yt`);
  await x.waitForTimeout(1500);
  const groupOf = async (url) => (await control.evaluate(() => chrome.tabs.query({}))).find((t) => t.url === url)?.groupId;
  const collapsed = async (url) => { const id = await groupOf(url); return id >= 0 ? (await control.evaluate((g) => chrome.tabGroups.get(g), id)).collapsed : "ungrouped"; };
  await expect.poll(async () => (await groupOf(`${origin}/a?site=x`)) >= 0 && (await groupOf(`${local}/b?site=yt`)) >= 0).toBe(true);
  for (let round = 0; round < 3; round++) {
    await x.bringToFront();
    await expect.poll(async () => [await collapsed(`${origin}/a?site=x`), await collapsed(`${local}/b?site=yt`)]).toEqual([false, true]);
    await yt.bringToFront();
    await expect.poll(async () => [await collapsed(`${origin}/a?site=x`), await collapsed(`${local}/b?site=yt`)]).toEqual([true, false]);
  }
  await x.close(); await yt.close(); await control.close();
});

async function setSettings(values) {
  const page = await context.newPage(); await page.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await page.evaluate(async (values) => { const { settings = {} } = await chrome.storage.local.get("settings"); await chrome.storage.local.set({ settings:{ ...settings, ...values } }); }, values);
  await page.close();
}

test("Claude reads open tabs into one row per page, with duplicate tabs folded together", async () => {
  await setSettings({ autoOrganize:false, dedupeOnNavigate:false, pageReader:"claude", anthropicApiKey:"test-key", claudeEndpoint:`${origin}/v1/messages` });
  const dash = await context.newPage(); await dash.goto(`chrome-extension://${extensionId}/dashboard.html#settings`);
  await dash.locator("#tabFeaturesEnabled").check(); // the feature switch reveals the Tabs list and its settings
  await expect(dash.getByRole("button", { name:"Tabs" })).toBeVisible();
  await dash.locator("#tabReadingEnabled").check(); // the real switch; the permission is already granted in the test copy
  await expect(dash.locator("#settingsStatus")).toHaveText("Saved. Your open tabs will be read in the background.");
  const first = await context.newPage(); await first.goto(`${origin}/a?read=1&utm_source=mail`);
  const copy = await context.newPage(); await copy.goto(`${origin}/a?read=1#again`);
  const other = await context.newPage(); await other.goto(`${origin}/b?read=1`);
  await rpc("read-tabs-now", { pass:"now" });

  const { tabDigest } = await api("storage", "tabDigest");
  expect(tabDigest[`${origin}/a?read=1`]).toMatchObject({ gist:"Summary of Alpha One", kind:"article", topics:["fixtures"] });
  expect(tabDigest[`${origin}/b?read=1`]).toMatchObject({ gist:"Summary of Beta Two" });
  const readAlpha = claudeRequests.filter((r) => r.body.messages[0].content.includes(`${origin}/a?read=1`));
  expect(readAlpha).toHaveLength(1); // two tabs, one page, read once
  expect(readAlpha[0].headers["x-api-key"]).toBe("test-key");
  expect(readAlpha[0].body.messages[0].content).toContain("Text:\nAlpha One");

  await dash.getByRole("button", { name:"Tabs" }).click();
  const alpha = dash.locator(`.tab-entry[data-key="${origin}/a?read=1"]`);
  await expect(alpha).toContainText("Summary of Alpha One");
  await expect(alpha.locator(".badge", { hasText:"×2" })).toBeVisible();
  await expect(dash.locator(`.tab-entry[data-key="${origin}/b?read=1"]`)).toContainText("Summary of Beta Two");
  await dash.screenshot({ path:"work/tabs-panel.png", fullPage:true });

  await alpha.getByRole("link", { name:"Alpha One" }).click();
  const activeUrls = () => dash.evaluate(async () => (await chrome.tabs.query({ active:true })).map((t) => t.url));
  await expect.poll(activeUrls).toContainEqual(expect.stringMatching(/\/a\?read=1/));

  // Turning reading off through the same switch deletes everything Claude read.
  await dash.getByRole("button", { name:"Settings" }).click();
  await dash.locator("#tabReadingEnabled").uncheck();
  await expect(dash.locator("#settingsStatus")).toHaveText("Saved. Tab reading is off and what Claude read was deleted.");
  expect((await api("storage", "tabDigest")).tabDigest).toBeUndefined();
  const before = claudeRequests.length; await rpc("read-tabs-now", { pass:"now" }); expect(claudeRequests.length).toBe(before);
  // Turning the feature itself off hides the Tabs list again.
  await dash.locator("#tabFeaturesEnabled").uncheck();
  await expect(dash.locator("#settingsStatus")).toHaveText("Saved. The Tabs list is off and tab reading was stopped.");
  await expect(dash.getByRole("button", { name:"Tabs" })).toBeHidden();
  await Promise.all([dash, first, copy, other].map((p) => p.close()));
});

test("Gemini Nano reads pages through the offscreen document and says plainly when it can't run", async () => {
  // Headless test Chromium has no on-device model, so this covers the worker ↔ offscreen round trip and the fallback message.
  await setSettings({ tabFeaturesEnabled:true, tabReadingEnabled:true, pageReader:"nano", anthropicApiKey:"", claudeEndpoint:`${origin}/v1/messages` });
  const page = await context.newPage(); await page.goto(`${origin}/b?nano=1`);
  const before = claudeRequests.length;
  expect((await rpc("read-tabs-now", { pass:"now" })).read).toBe(0);
  expect(claudeRequests.length).toBe(before); // nothing leaves the computer with Nano chosen
  const { tabReadingError } = await api("storage", "tabReadingError");
  expect(tabReadingError).toMatch(/^Gemini Nano isn't available (in this version of Chrome|on this computer)\. Choose Claude under Tab reading in Settings\.$/);
  const dash = await context.newPage(); await dash.goto(`chrome-extension://${extensionId}/dashboard.html#tabs`);
  await expect(dash.locator("#tabReadingStatus")).toHaveText(tabReadingError);
  await expect(dash.locator(`.tab-entry[data-key="${origin}/b?nano=1"]`)).toContainText("Not read yet");
  await setSettings({ tabReadingEnabled:false });
  await setSettings({ tabFeaturesEnabled:false });
  expect((await rpc("ask-tabs", { question:"anything" })).error).toBe("Turn on the Tabs list in Settings to ask about your tabs.");
  await Promise.all([dash, page].map((p) => p.close()));
});

test("asking a vague question in the popup finds the right tab across all open tabs", async () => {
  await setSettings({ tabFeaturesEnabled:true, askModel:"claude", anthropicApiKey:"test-key", claudeEndpoint:`${origin}/v1/messages` });
  const page = await context.newPage(); await page.goto(`${origin}/b?ask=1`);
  const { tabDigest = {} } = await api("storage", "tabDigest");
  await api("setStorage", { tabDigest:{ ...tabDigest, [`${origin}/b?ask=1`]:{ title:"Beta Two", readAt:Date.now(), gist:"Port strike talks resume", kind:"news", topics:["ports", "labor"] } } });

  const popup = await context.newPage(); await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.getByRole("searchbox", { name:"Ask about your open tabs" }).fill("that news thing about the ports");
  await popup.keyboard.press("Enter");
  await expect(popup.locator(".ask-answer")).toHaveText("That's the port strike article.");
  const match = popup.locator(".ask-matches li");
  await expect(match).toHaveCount(1); // the out-of-range pick is dropped
  await expect(match).toContainText("Port strike talks resume");
  await expect(popup.locator(".ask-note")).toHaveText(/^Answered by Claude from \d+ open pages?\.$/);

  const asked = claudeRequests.at(-1);
  expect(asked.body.system).toMatch(/^You help a person find/);
  expect(asked.body.messages[0].content).toContain("news — Port strike talks resume (ports, labor)");
  expect(asked.body.messages[0].content).toMatch(/Question: that news thing about the ports$/);

  const control = await context.newPage(); await control.goto(`chrome-extension://${extensionId}/dashboard.html`);
  await match.getByRole("link").click();
  await expect.poll(async () => popup.isClosed()).toBe(true); // the popup closes after switching tabs
  await expect.poll(() => control.evaluate(async () => (await chrome.tabs.query({ active:true })).map((t) => t.url))).toContain(`${origin}/b?ask=1`);
  await Promise.all([control, page].map((p) => p.close()));
});

test("asking with Gemini Nano explains when it can't run and sends nothing anywhere", async () => {
  await setSettings({ tabFeaturesEnabled:true, askModel:"nano" });
  const page = await context.newPage(); await page.goto(`${origin}/a?nano-ask=1`);
  const before = claudeRequests.length;
  const dash = await context.newPage(); await dash.goto(`chrome-extension://${extensionId}/dashboard.html#tabs`);
  await dash.getByRole("searchbox", { name:"Ask about your open tabs" }).fill("where was that recipe");
  await dash.keyboard.press("Enter");
  await expect(dash.locator("#tabAsk .ask-answer.error")).toHaveText(/^Gemini Nano isn't available/);
  expect(claudeRequests.length).toBe(before);
  await setSettings({ tabFeaturesEnabled:false });
  expect((await rpc("ask-tabs", { question:"anything" })).error).toBe("Turn on the Tabs list in Settings to ask about your tabs.");
  await Promise.all([dash, page].map((p) => p.close()));
});
