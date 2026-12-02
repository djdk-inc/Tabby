import {
  DEFAULTS, FOCUS_TAB_LIMIT, adjacentTabId, canonicalUrl, chooseDuplicateKeeper, groupTitle,
  addToErrorLog, focusLimitExceeded, groupsInOrder, upgradeFocusDefaults, isFocusScheduleActive, isProtected, isWebUrl, mergePlan, restrictedDomainForUrl, tabDestination,
  type ErrorEntry, type Session, type Settings
} from "./core";
import { UserFacingError } from "./errors";
import type { FocusStatus } from "./messages";
import { BUILD_VERSION, reloadIfFolderUpdated } from "./self-update";

type Tab = chrome.tabs.Tab;
type GroupColor = `${chrome.tabGroups.Color}`;
type TabDomains = Record<string, string | null>;
type ActiveGroups = Record<string, number>;

const COLORS: GroupColor[] = ["blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey"];
const organizing = new Map<number, Promise<{ groups: number; tabs: number }>>();
const collapseTimers = new Map<number, ReturnType<typeof setTimeout>>();
const activationQueues = new Map<number, Promise<void>>();
let focusLimitQueue: Promise<unknown> = Promise.resolve();

async function settings(): Promise<Settings> {
  const { settings: saved } = await chrome.storage.local.get("settings") as { settings?: Partial<Settings> };
  return { ...DEFAULTS, ...saved };
}

async function initialize(): Promise<void> {
  const activeTabs = await chrome.tabs.query({ active:true, windowType:"normal" });
  await chrome.storage.session.set({ activeGroupByWindow:Object.fromEntries(activeTabs.map((tab) => [tab.windowId, tab.groupId])) });
  await chrome.alarms.create("inactive-collapse", { periodInMinutes: 1 });
}

async function focusStatus(cfg: Settings | null = null, now = new Date()): Promise<FocusStatus> {
  const current = cfg || await settings();
  return {
    enabled: Boolean(current.focusLimitEnabled),
    active: Boolean(current.focusLimitEnabled && isFocusScheduleActive(now, current.focusStart, current.focusEnd, current.focusDays)),
    limit: FOCUS_TAB_LIMIT,
    start: current.focusStart,
    end: current.focusEnd,
    days: current.focusDays,
    domains: current.focusDomains
  };
}

// Each tab's limited domain as last seen (null when on none), so a tab moving around inside a
// domain is told apart from one entering it. Session storage survives service-worker restarts.
// A tab with no entry yet is one this worker never saw open; its first navigation is only recorded.
type LimitResult = { closed: false } | { closed: true; domain: string };
async function enforceTabLimit(tab: Tab, { created = false } = {}): Promise<LimitResult> {
  const tabId = tab?.id;
  if (!tabId) return { closed: false };
  const cfg = await settings();
  const { focusTabDomains = {} } = await chrome.storage.session.get("focusTabDomains") as { focusTabDomains?: TabDomains };
  const known = Object.hasOwn(focusTabDomains, tabId);
  const prior = focusTabDomains[tabId];
  focusTabDomains[tabId] = restrictedDomainForUrl(tabDestination(tab), cfg.focusDomains);
  await chrome.storage.session.set({ focusTabDomains });
  if (!created && !known) return { closed: false };
  if (!(await focusStatus(cfg)).active) return { closed: false };
  const domain = focusLimitExceeded(tab, prior, await chrome.tabs.query({ windowType: "normal" }), cfg.focusDomains);
  if (!domain) return { closed: false };
  await unlessStripChanged(() => chrome.tabs.remove(tabId));
  return { closed: true, domain };
}

// A Tabby reload (self-update) or browser restart empties session storage. Recording every open tab
// before any check runs means a tab already open then still counts as entering a domain later.
async function seedFocusTabDomains(): Promise<void> {
  if ((await chrome.storage.session.get("focusTabDomains") as { focusTabDomains?: TabDomains }).focusTabDomains) return;
  const { focusDomains } = await settings();
  const tabs = await chrome.tabs.query({});
  await chrome.storage.session.set({ focusTabDomains:Object.fromEntries(tabs.map((tab) => [tab.id, restrictedDomainForUrl(tab.url || "", focusDomains)])) });
}
focusLimitQueue = seedFocusTabDomains().catch(() => {});

// Checks run one at a time in event order, so a burst of new tabs sees each earlier close.
function queueFocusLimitCheck(tab: Tab, options?: { created?: boolean }): Promise<LimitResult> {
  const next = focusLimitQueue.then(() => enforceTabLimit(tab, options));
  focusLimitQueue = next.catch(() => {});
  return next;
}

chrome.runtime.onInstalled.addListener(() => inBackground(initialize()));
// One-time settings migration, run whenever the worker starts until it has run once. Not tied to
// onInstalled, which Chrome does not fire for every way an unpacked folder gets updated.
inBackground((chrome.storage.local.get(["settings", "migrations"]) as Promise<{ settings?: Partial<Settings>; migrations?: Record<string, boolean> }>).then(({ settings, migrations = {} }) => {
  if (migrations.focusDefaults21) return;
  const upgraded = upgradeFocusDefaults(settings);
  return chrome.storage.local.set({ ...(upgraded !== settings ? { settings: upgraded } : {}), migrations: { ...migrations, focusDefaults21: true } });
}));
chrome.runtime.onStartup.addListener(() => inBackground(initialize()));

// Tabs and groups can change while Tabby works (user closes a tab, a duplicate is removed,
// a link opens into a group). These Chrome errors mean "the strip moved under us"; the
// next organize pass converges, so the step is skipped instead of failing the whole run.
const TAB_STRIP_RACES = ["No tab with id", "No group with id", "No window with id", "in the middle of another group", "Tabs cannot be edited right now"];
async function unlessStripChanged<T>(step: () => Promise<T>): Promise<T | null> {
  try { return await step(); } catch (error) {
    if (TAB_STRIP_RACES.some((text) => String((error as Error | null)?.message).includes(text))) return null;
    throw error;
  }
}
// Error log: every unexpected failure is kept in storage and mirrored to
// <Downloads>/tabby_errors.json so known errors can be fixed later.
const ERROR_FILE = "tabby_errors.json";
const VERSION = chrome.runtime.getManifest().version;
let errorLogQueue = Promise.resolve();
let errorFileTimer: ReturnType<typeof setTimeout> | undefined;
const erasingDownloads = new Set<number>();

function recordError(error: unknown, source: string): Promise<void> {
  if (error instanceof UserFacingError) return Promise.resolve();
  const err = error as { message?: unknown; stack?: unknown } | null;
  const entry = { message: String(err?.message || error), source, stack: typeof err?.stack === "string" ? err.stack : null, version: VERSION };
  console.warn(`Tabby error (${source}):`, entry.message);
  errorLogQueue = errorLogQueue.then(async () => {
    const { errorLog = [] } = await chrome.storage.local.get("errorLog") as { errorLog?: ErrorEntry[] };
    await chrome.storage.local.set({ errorLog: addToErrorLog(errorLog, entry, new Date().toISOString()) });
    scheduleErrorFile();
  }).catch(() => {});
  return errorLogQueue;
}

// Every change to the log goes through this one debounced write. Two downloads of tabby_errors.json
// started together race in Chrome: one is cancelled and the other never finishes, so the file keeps
// the old version and a temp file is left in Downloads (seen on update, when two cleanups both wrote).
function scheduleErrorFile(): void {
  clearTimeout(errorFileTimer);
  errorFileTimer = setTimeout(() => writeErrorFile().catch((e) => console.warn("Tabby could not write error file:", e?.message)), 2000);
}

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function writeErrorFile(): Promise<number> {
  const { errorLog = [] } = await chrome.storage.local.get("errorLog") as { errorLog?: ErrorEntry[] };
  const body = JSON.stringify({ extension: "Tabby", version: VERSION, updatedAt: new Date().toISOString(), errors: errorLog }, null, 2);
  const id = await chrome.downloads.download({
    url: `data:application/json;base64,${base64(body)}`, filename: ERROR_FILE, conflictAction: "overwrite", saveAs: false
  });
  erasingDownloads.add(id);
  return id;
}

// Keep the file but drop it from Chrome's download history.
chrome.downloads.onChanged.addListener((delta) => {
  if (!erasingDownloads.has(delta.id) || delta.state?.current !== "complete") return;
  erasingDownloads.delete(delta.id);
  chrome.downloads.erase({ id: delta.id });
});

// A new version starts a fresh log: fixed errors disappear, unfixed ones get logged again. Chrome does
// not fire onInstalled for every way an unpacked folder is updated, so the worker also drops entries
// from other versions whenever it starts.
inBackground((chrome.storage.local.get("errorLog") as Promise<{ errorLog?: ErrorEntry[] }>).then(({ errorLog = [] }) => {
  // Also drop what a stale pre-2.6.3 worker logs when a page asks its version: it does not know the
  // message, and it reads the new manifest, so the entry carries the new version but is not a bug.
  const current = errorLog.filter((entry) => entry.version === VERSION && entry.source !== "action:build-version");
  if (current.length !== errorLog.length) return chrome.storage.local.set({ errorLog: current }).then(scheduleErrorFile);
}));
chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason !== "update") return;
  inBackground(chrome.storage.local.set({ errorLog: [] }).then(scheduleErrorFile));
});

self.addEventListener("unhandledrejection", (event) => recordError(event.reason, "unhandled"));
self.addEventListener("error", (event) => recordError(event.error || event.message, "uncaught"));

// Background listeners are best-effort; failures go to the error log, never uncaught.
function inBackground(promise: Promise<unknown>, source = "background"): void {
  promise.catch((error) => recordError(error, source));
}

async function organizeWindow(windowId: number | undefined): Promise<{ groups: number; tabs: number }> {
  if (!windowId) return { groups: 0, tabs: 0 };
  const running = organizing.get(windowId);
  if (running) return running;
  const task = (async () => {
    const cfg = await settings();
    const tabs = await chrome.tabs.query({ windowId });
    const buckets = new Map<string, number[]>();
    for (const tab of tabs) {
      if (!tab.id || !isWebUrl(tab.url) || isProtected(tab, cfg)) continue;
      const label = groupTitle(tab.url, cfg.groupingMode, cfg.useSiteIcons);
      if (!label) continue;
      const bucket = buckets.get(label) ?? [];
      bucket.push(tab.id);
      buckets.set(label, bucket);
    }
    const existing = new Map((await chrome.tabGroups.query({ windowId })).map((g) => [g.title, g]));
    const sorted = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (let i = 0; i < sorted.length; i++) {
      const [label, tabIds] = sorted[i]!;
      const prior = existing.get(label);
      await unlessStripChanged(async () => {
        // Without createProperties.windowId Chrome creates the group in the focused window and moves the
        // tabs there (across profiles that throws "Tabs can only be moved between windows in the same profile").
        const groupId = await chrome.tabs.group(prior ? { tabIds: tabIds as [number, ...number[]], groupId: prior.id } : { tabIds: tabIds as [number, ...number[]], createProperties: { windowId } });
        await chrome.tabGroups.update(groupId, { title: label, color: COLORS[i % COLORS.length] as chrome.tabGroups.Color });
      });
    }
    // Alphabetical order: move groups last-to-first to just after the pinned tabs. That spot is
    // always a group boundary, so no index is precomputed against a strip that may change.
    const groups = await chrome.tabGroups.query({ windowId });
    const titleOf = new Map(groups.map((g) => [g.id, g.title]));
    // Leave an already-sorted strip alone so repeated passes never visibly reshuffle tabs.
    if (groupsInOrder(await chrome.tabs.query({ windowId }), (id) => titleOf.get(id) ?? undefined)) return { groups: groups.length, tabs: [...buckets.values()].reduce((n, ids) => n + ids.length, 0) };
    groups.sort((a, b) => (b.title || "").localeCompare(a.title || ""));
    for (const group of groups) {
      await unlessStripChanged(async () => {
        const pinned = (await chrome.tabs.query({ windowId, pinned: true })).length;
        await chrome.tabGroups.move(group.id, { index: pinned });
      });
    }
    return { groups: groups.length, tabs: [...buckets.values()].reduce((n, ids) => n + ids.length, 0) };
  })();
  organizing.set(windowId, task);
  try {
    return await task;
  } finally {
    if (organizing.get(windowId) === task) organizing.delete(windowId);
  }
}

async function dedupeWindow(windowId: number): Promise<{ removed: number }> {
  const cfg = await settings();
  const tabs = await chrome.tabs.query({ windowId });
  const buckets = new Map<string, (Tab & { id: number })[]>();
  for (const tab of tabs) {
    if (!tab.id || !tab.url || !isWebUrl(tab.url)) continue;
    const key = canonicalUrl(tab.url, cfg.stripTracking);
    const bucket = buckets.get(key) ?? [];
    bucket.push(tab as Tab & { id: number });
    buckets.set(key, bucket);
  }
  const remove: number[] = [];
  for (const same of buckets.values()) {
    if (same.length < 2) continue;
    const keep = chooseDuplicateKeeper(same, cfg);
    remove.push(...same.filter((tab) => tab.id !== keep.id && !isProtected(tab, cfg)).map((tab) => tab.id));
  }
  if (remove.length) await chrome.tabs.remove(remove);
  return { removed: remove.length };
}

async function collapseInactiveGroups(): Promise<{ collapsed: number }> {
  const cfg = await settings();
  if (!cfg.collapseInactive) return { collapsed: 0 };
  const cutoff = Date.now() - cfg.inactiveMinutes * 60_000;
  let collapsed = 0;
  for (const group of await chrome.tabGroups.query({})) {
    const tabs = await chrome.tabs.query({ groupId: group.id });
    if (!group.collapsed && tabs.length && tabs.every((tab) => !tab.active && (tab.lastAccessed || 0) < cutoff)) {
      await chrome.tabGroups.update(group.id, { collapsed: true });
      collapsed++;
    }
  }
  return { collapsed };
}

async function mergeWindows(targetWindowId: number): Promise<{ windows: number; moved: number }> {
  const target = await chrome.windows.get(targetWindowId);
  const plan = mergePlan(await chrome.windows.getAll({ windowTypes: ["normal"], populate: true }), target);
  let moved = 0, windows = 0;
  for (const { targetId, sources } of plan) {
    for (const win of sources) {
      const tabs = win.tabs || [];
      const pinned = tabs.filter((t) => t.pinned);
      const regular = tabs.filter((t) => !t.pinned);
      for (const tab of pinned) {
        if (!tab.id) continue;
        const tabId = tab.id;
        if (await unlessStripChanged(() => chrome.tabs.move(tabId, { windowId: targetId, index: -1 })) === null) continue;
        await unlessStripChanged(() => chrome.tabs.update(tabId, { pinned: true, muted: Boolean(tab.mutedInfo?.muted) }));
        moved++;
      }
      const regularIds = regular.map((t) => t.id).filter((id): id is number => Boolean(id));
      if (regularIds.length && await unlessStripChanged(() => chrome.tabs.move(regularIds, { windowId: targetId, index: -1 })) !== null) {
        moved += regularIds.length;
      }
      windows++;
    }
    if (targetId !== targetWindowId) await organizeWindow(targetId);
  }
  await organizeWindow(targetWindowId);
  return { windows, moved };
}

async function organizeEverything(windowId: number) {
  const merged = await mergeWindows(windowId);
  const deduped = await dedupeWindow(windowId);
  const organized = await organizeWindow(windowId);
  const collapsed = await collapseInactiveGroups();
  return { ...merged, ...deduped, ...organized, ...collapsed };
}

async function saveCurrentSession(name?: string): Promise<Session> {
  const windows = await chrome.windows.getAll({ windowTypes: ["normal"], populate: true });
  const groups = await chrome.tabGroups.query({});
  const session: Session = {
    id: crypto.randomUUID(), name: name || `Session ${new Date().toLocaleString()}`, createdAt: Date.now(),
    windows: windows.map((w) => ({ incognito: w.incognito, tabs: (w.tabs || []).filter((t) => isWebUrl(t.url)).map((t) => ({
      url: t.url as string, title: t.title, pinned: t.pinned, muted: t.mutedInfo?.muted || false,
      group: groups.find((g) => g.id === t.groupId)?.title || null
    })) }))
  };
  const { sessions = [] } = await chrome.storage.local.get("sessions") as { sessions?: Session[] };
  await chrome.storage.local.set({ sessions: [session, ...sessions] });
  return session;
}

async function findSession(id: string): Promise<Session> {
  const { sessions = [] } = await chrome.storage.local.get("sessions") as { sessions?: Session[] };
  const session = sessions.find((s) => s.id === id);
  if (!session) throw new UserFacingError("Session not found");
  return session;
}

// Reopens a saved window in the mode it was saved in (incognito or regular).
async function restoreWindow(savedWindow: Session["windows"][number], focused: boolean): Promise<number | null> {
  const urls = savedWindow.tabs.map((t) => t.url);
  if (!urls.length) return null;
  if (savedWindow.incognito && !(await chrome.extension.isAllowedIncognitoAccess())) {
    throw new UserFacingError("Allow Tabby in Incognito (chrome://extensions → Tabby → Details) to restore incognito windows.");
  }
  const win = await chrome.windows.create({ url: urls, focused, incognito: Boolean(savedWindow.incognito) });
  if (!win?.id) return null;
  const tabs = await chrome.tabs.query({ windowId: win.id });
  for (let i = 0; i < tabs.length; i++) {
    const tabId = tabs[i]?.id;
    if (tabId) await unlessStripChanged(() => chrome.tabs.update(tabId, { pinned: savedWindow.tabs[i]?.pinned || false, muted: savedWindow.tabs[i]?.muted || false }));
  }
  await organizeWindow(win.id);
  return win.id;
}

async function restoreSession(id: string): Promise<{ windows: number }> {
  const session = await findSession(id);
  const created: number[] = [];
  for (const [index, savedWindow] of session.windows.entries()) {
    const winId = await restoreWindow(savedWindow, index === 0);
    if (winId) created.push(winId);
  }
  return { windows: created.length };
}

async function restoreSessionWindow(id: string, index: number): Promise<{ windows: number }> {
  const savedWindow = (await findSession(id)).windows[index];
  if (!savedWindow) throw new UserFacingError("Window not found");
  return { windows: (await restoreWindow(savedWindow, true)) ? 1 : 0 };
}

// Activating a tab in a collapsed group expands it; the activation listener collapses the group left behind.
async function cycleTab(windowId: number, step: number): Promise<{ activated: number | null }> {
  const tabs = await chrome.tabs.query({ windowId });
  const target = adjacentTabId(tabs, tabs.find((tab) => tab.active)?.id, Number(step) || 0);
  if (target === null) return { activated: null };
  try { await chrome.tabs.update(target, { active:true }); } catch { return { activated: null }; }
  return { activated: target };
}

interface Message { type: string; windowId?: number; step?: number; name?: string; id?: string; index?: number; message?: string; stack?: string | null; source?: string }

chrome.runtime.onMessage.addListener((message: Message, sender, sendResponse) => {
  (async (): Promise<object> => {
    const current = sender.tab?.windowId || (await chrome.windows.getCurrent()).id!;
    switch (message.type) {
      case "organize-all": return organizeEverything(message.windowId || current);
      case "organize": return organizeWindow(message.windowId || current);
      case "dedupe": return dedupeWindow(message.windowId || current);
      case "merge": return mergeWindows(message.windowId || current);
      case "collapse": return collapseInactiveGroups();
      case "cycle-tab": return cycleTab(message.windowId || current, message.step ?? 1);
      case "save-session": return saveCurrentSession(message.name);
      case "restore-session": return restoreSession(String(message.id));
      case "restore-window": return restoreSessionWindow(String(message.id), Number(message.index));
      case "log-error": await recordError({ message: message.message, stack: message.stack }, message.source || "page"); return {};
      case "focus-status": return focusStatus();
      case "build-version": return { version: BUILD_VERSION };
      case "delete-session": {
        const { sessions = [] } = await chrome.storage.local.get("sessions") as { sessions?: Session[] };
        await chrome.storage.local.set({ sessions: sessions.filter((x) => x.id !== message.id) }); return { deleted: 1 };
      }
      default: throw new Error(`Unknown action: ${message.type}`);
    }
  })().then((result) => sendResponse({ ok: true, ...result })).catch((error) => {
    recordError(error, `action:${message.type}`);
    sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
  });
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => inBackground((async () => {
  if (!change.url && change.status !== "complete") return;
  if (change.url && (await queueFocusLimitCheck(tab)).closed) return;
  const cfg = await settings();
  if (cfg.dedupeOnNavigate && tab.windowId) await unlessStripChanged(() => dedupeWindow(tab.windowId));
  if (cfg.autoOrganize && tab.windowId) await unlessStripChanged(() => organizeWindow(tab.windowId));
})()));
chrome.tabs.onCreated.addListener((tab) => inBackground((async () => {
  if ((await queueFocusLimitCheck(tab, { created: true })).closed) return;
  const cfg = await settings();
  if (cfg.autoOrganize && tab.windowId) setTimeout(() => inBackground(unlessStripChanged(() => organizeWindow(tab.windowId))), 600);
})()));
chrome.tabs.onRemoved.addListener((tabId) => {
  const cleanup = focusLimitQueue.then(async () => {
    const { focusTabDomains = {} } = await chrome.storage.session.get("focusTabDomains") as { focusTabDomains?: TabDomains };
    delete focusTabDomains[tabId];
    await chrome.storage.session.set({ focusTabDomains });
  });
  focusLimitQueue = cleanup.catch(() => {});
});
async function handleTabActivated({ tabId, windowId }: { tabId: number; windowId: number }): Promise<void> {
  const [tab, cfg, stored] = await Promise.all([
    chrome.tabs.get(tabId), settings(), chrome.storage.session.get("activeGroupByWindow")
  ]);
  const activeGroupByWindow: ActiveGroups = (stored as { activeGroupByWindow?: ActiveGroups }).activeGroupByWindow || {};
  const previousGroupId = activeGroupByWindow[windowId];
  if (tab.groupId >= 0) await chrome.tabGroups.update(tab.groupId, { collapsed:false });
  activeGroupByWindow[windowId] = tab.groupId;
  await chrome.storage.session.set({ activeGroupByWindow });
  clearTimeout(collapseTimers.get(windowId));
  if (cfg.collapseOnLeave && previousGroupId !== undefined && Number.isInteger(previousGroupId) && previousGroupId >= 0 && previousGroupId !== tab.groupId) {
    collapseTimers.set(windowId, setTimeout(async () => {
      try {
        const latest = (await chrome.storage.session.get("activeGroupByWindow") as { activeGroupByWindow?: ActiveGroups }).activeGroupByWindow || {};
        const priorTabs = await chrome.tabs.query({ groupId:previousGroupId as number });
        if (latest[windowId] !== previousGroupId && priorTabs.every((priorTab) => !priorTab.active)) {
          await chrome.tabGroups.update(previousGroupId as number, { collapsed:true });
        }
      } catch {} finally { collapseTimers.delete(windowId); }
    }, 300));
  }
}
function queueActivation(windowId: number, work: () => Promise<void>): void {
  const prior = activationQueues.get(windowId) || Promise.resolve();
  const next = prior.then(work).catch(() => {});
  activationQueues.set(windowId, next);
  next.finally(() => { if (activationQueues.get(windowId) === next) activationQueues.delete(windowId); });
}
chrome.tabs.onActivated.addListener((info) => queueActivation(info.windowId, () => handleTabActivated(info)));
// The active tab joining a group (Organize, the user dragging it) makes that the group a later switch leaves.
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!("groupId" in change) || !tab.active) return;
  queueActivation(tab.windowId, async () => {
    const activeGroupByWindow = (await chrome.storage.session.get("activeGroupByWindow") as { activeGroupByWindow?: ActiveGroups }).activeGroupByWindow || {};
    activeGroupByWindow[tab.windowId] = change.groupId as number;
    await chrome.storage.session.set({ activeGroupByWindow });
  });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== "inactive-collapse") return;
  inBackground(unlessStripChanged(collapseInactiveGroups));
  reloadIfFolderUpdated();
});
reloadIfFolderUpdated();
// Brief ✓ on the toolbar icon so a keyboard save is visible.
async function flashSaved(): Promise<void> {
  await chrome.action.setBadgeBackgroundColor({ color: "#2e7d32" });
  await chrome.action.setBadgeText({ text: "✓" });
  setTimeout(() => inBackground(chrome.action.setBadgeText({ text: "" })), 2000);
}

chrome.commands.onCommand.addListener((command) => inBackground((async () => {
  const windowId = (await chrome.windows.getCurrent()).id;
  if (!windowId) return;
  if (command === "organize-tabs") await organizeEverything(windowId);
  if (command === "save-session") { await saveCurrentSession(); await flashSaved(); }
  if (command === "next-tab") await cycleTab(windowId, 1);
  if (command === "previous-tab") await cycleTab(windowId, -1);
})()));
