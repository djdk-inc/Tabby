import { FLAGS, type FlagName, type Flags } from "./flags";

// Pure logic with non-obvious behavior. No chrome.* calls here: the service worker wires these
// functions to the browser, and unit tests and evals import them directly.

export type GroupingMode = "domain" | "subdomain";

// Every on/off setting is a feature with a flag (src/flags.ts); the compiler enforces it below.
export type Settings = Flags & {
  groupingMode: GroupingMode;
  inactiveMinutes: number;
  focusStart: string;
  focusEnd: string;
  focusDays: number[];
  focusDomains: string[];
};
type BooleanKeys<T> = { [K in keyof T]: T[K] extends boolean ? K : never }[keyof T];
// Fails to compile if an on/off setting is added without a flag in FLAG_REGISTRY.
const everyToggleHasAFlag: Exclude<BooleanKeys<Settings>, FlagName> extends never ? true : never = true;
void everyToggleHasAFlag;

/** The subset of chrome.tabs.Tab the pure logic reads; tests build these by hand. */
export interface TabLike {
  id?: number;
  url?: string;
  pendingUrl?: string;
  title?: string;
  pinned?: boolean;
  audible?: boolean;
  active?: boolean;
  lastAccessed?: number;
  groupId?: number;
  index?: number;
}

export interface WindowLike { id?: number; incognito?: boolean }

export interface SavedTab { url: string; title?: string; pinned?: boolean; muted?: boolean; group?: string | null }
export interface SavedWindow { incognito?: boolean; tabs: SavedTab[] }
export interface Session { id: string; name: string; createdAt: number; windows: SavedWindow[] }

export interface ErrorEntry {
  message: string;
  source: string;
  stack: string | null;
  version: string | undefined;
  count: number;
  firstSeen: string;
  lastSeen: string;
}

// Every on/off setting's default is its feature flag (src/flags.ts); the rest are plain defaults.
export const DEFAULTS: Settings = {
  ...FLAGS,
  groupingMode: "domain",
  inactiveMinutes: 30,
  focusStart: "00:00",
  focusEnd: "00:00",
  focusDays: [0, 1, 2, 3, 4, 5, 6],
  focusDomains: ["youtube.com", "reddit.com", "x.com", "instagram.com", "tiktok.com"]
};

export const FOCUS_TAB_LIMIT = 3;

// Before 2.1.0 focus limits defaulted to off, 09:00–17:00, weekdays. A schedule still equal to that
// old default was never chosen, so it becomes all day, every day. The on/off switch is kept, unless it
// is off and the current default (feature flag focusLimitEnabled) is on. Custom schedules are kept.
export function upgradeFocusDefaults<T extends Partial<Settings> | undefined>(settings: T): T {
  if (!settings) return settings;
  const oldSchedule = settings.focusStart === "09:00" && settings.focusEnd === "17:00" && JSON.stringify(settings.focusDays) === "[1,2,3,4,5]";
  if (!oldSchedule) return settings;
  const { focusLimitEnabled, focusStart, focusEnd, focusDays } = DEFAULTS;
  return { ...settings, focusStart, focusEnd, focusDays, focusLimitEnabled: settings.focusLimitEnabled || focusLimitEnabled };
}

const MULTIPART_SUFFIXES = new Set(["co.uk", "org.uk", "com.au", "co.jp", "co.nz", "com.br"]);
const TRACKING = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid)$/i;
const SITE_ICONS = new Map<string, string>([
  ["x.com", "𝕏"],
  ["twitter.com", "𝕏"],
  ["youtube.com", "▶"],
  ["reddit.com", "👽"],
  ["wikipedia.org", "W"],
  ["spotify.com", "♫"],
  ["slack.com", "✣"],
  ["discord.com", "◉"],
  ["instagram.com", "◎"],
  ["tiktok.com", "♪"],
  ["linkedin.com", "in"],
  ["facebook.com", "f"]
]);

export interface MergeStep<W extends WindowLike> { targetId: number; sources: W[] }

// Chrome cannot move tabs between incognito and regular windows, so merge like with like:
// windows of the target's mode go into the target; the other mode goes into its first window.
export function mergePlan<W extends WindowLike>(windows: W[], target: WindowLike): MergeStep<W>[] {
  const plan: MergeStep<W>[] = [];
  for (const incognito of [Boolean(target.incognito), !target.incognito]) {
    const same = windows.filter((w) => Boolean(w.incognito) === incognito);
    const into = incognito === Boolean(target.incognito) ? target : same[0];
    const sources = same.filter((w) => w.id !== into?.id);
    if (sources.length && into?.id !== undefined) plan.push({ targetId: into.id, sources });
  }
  return plan;
}

export function isWebUrl(url: string | undefined = ""): boolean {
  return /^https?:\/\//i.test(url);
}

/** Parses a web URL; null for anything Chrome could still report but URL cannot parse. */
function parseWeb(raw: string | undefined): URL | null {
  if (!isWebUrl(raw)) return null;
  try { return new URL(raw as string); } catch { return null; }
}

export function canonicalUrl(raw: string, stripTracking = true): string {
  const url = parseWeb(raw);
  if (!url) return raw;
  url.hash = "";
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  if (stripTracking) {
    [...url.searchParams.keys()].forEach((key) => TRACKING.test(key) && url.searchParams.delete(key));
    url.searchParams.sort();
  }
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

export function groupLabel(raw: string | undefined, mode: GroupingMode = "domain"): string | null {
  const url = parseWeb(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (mode === "subdomain" || host === "localhost" || /^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) return host;
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const suffix2 = parts.slice(-2).join(".");
  return MULTIPART_SUFFIXES.has(suffix2) ? parts.slice(-3).join(".") : suffix2;
}

export function groupTitle(raw: string | undefined, mode: GroupingMode = "domain", useSiteIcons = true): string | null {
  const label = groupLabel(raw, mode);
  if (!label || !useSiteIcons) return label;
  const domain = groupLabel(raw, "domain");
  return (domain && SITE_ICONS.get(domain)) || label;
}

export function isProtected(tab: TabLike, settings: Pick<Settings, "protectPinned" | "protectAudible">): boolean {
  return Boolean((settings.protectPinned && tab.pinned) || (settings.protectAudible && tab.audible));
}

export function chooseDuplicateKeeper<T extends TabLike & { id: number }>(tabs: T[], settings: Pick<Settings, "protectPinned" | "protectAudible">): T {
  const keeper = [...tabs].sort((a, b) =>
    Number(isProtected(b, settings)) - Number(isProtected(a, settings)) ||
    Number(Boolean(b.active)) - Number(Boolean(a.active)) ||
    (b.lastAccessed || 0) - (a.lastAccessed || 0) ||
    a.id - b.id
  )[0];
  if (!keeper) throw new Error("chooseDuplicateKeeper needs at least one tab");
  return keeper;
}

export function normalizeFocusDomains(value: unknown = []): string[] {
  const entries: unknown[] = Array.isArray(value) ? value : String(value).split(/[\s,]+/);
  return [...new Set(entries.map((entry) => {
    const raw = String(entry || "").trim().toLowerCase();
    if (!raw) return null;
    try {
      return new URL(raw.includes("://") ? raw : `https://${raw}`).hostname.replace(/^www\./, "") || null;
    } catch {
      return null;
    }
  }).filter((d): d is string => Boolean(d)))];
}

export function restrictedDomainForUrl(raw: string | undefined, domains: unknown = []): string | null {
  const url = parseWeb(raw);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  return normalizeFocusDomains(domains).find((domain) => host === domain || host.endsWith(`.${domain}`)) || null;
}

// Where a tab is, or is about to be: a tab still loading counts by the URL it is heading to.
export function tabDestination(tab: TabLike): string {
  return tab.pendingUrl || tab.url || "";
}

// A tab that enters a limited domain (it was not already on it) is over the limit when
// FOCUS_TAB_LIMIT other tabs already hold that domain. Every tab counts, pinned and audible
// ones included; navigating within the domain is never limited. Returns the domain, or null.
export function focusLimitExceeded(tab: TabLike, priorDomain: string | null | undefined, allTabs: TabLike[], domains: unknown, limit = FOCUS_TAB_LIMIT): string | null {
  const domain = restrictedDomainForUrl(tabDestination(tab), domains);
  if (!domain || domain === priorDomain) return null;
  const holding = allTabs.filter((other) => other.id !== tab.id && restrictedDomainForUrl(tabDestination(other), domains) === domain);
  return holding.length >= limit ? domain : null;
}

function minuteOfDay(value: unknown): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(String(value));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

export function isFocusScheduleActive(now: Date | number | string, start = "09:00", end = "17:00", days: unknown = [1, 2, 3, 4, 5]): boolean {
  const date = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(date.getTime())) return false;
  const startMinute = minuteOfDay(start);
  const endMinute = minuteOfDay(end);
  if (startMinute === null || endMinute === null) return false;
  const enabledDays = new Set((Array.isArray(days) ? days : []).map(Number));
  const currentMinute = date.getHours() * 60 + date.getMinutes();
  if (startMinute === endMinute) return enabledDays.has(date.getDay());
  if (startMinute < endMinute) {
    return enabledDays.has(date.getDay()) && currentMinute >= startMinute && currentMinute < endMinute;
  }
  if (currentMinute >= startMinute) return enabledDays.has(date.getDay());
  const previousDay = (date.getDay() + 6) % 7;
  return currentMinute < endMinute && enabledDays.has(previousDay);
}

// True when the strip already reads: pinned tabs, then every group in alphabetical order, then
// ungrouped tabs. Tabs are in strip order; titleOf maps a groupId to its title.
export function groupsInOrder(tabs: TabLike[], titleOf: (groupId: number) => string | undefined): boolean {
  const seen: number[] = []; let ungroupedSeen = false;
  for (const tab of tabs) {
    if (tab.pinned) continue;
    const groupId = tab.groupId ?? -1;
    if (groupId < 0) { ungroupedSeen = true; continue; }
    if (seen.at(-1) === groupId) continue;
    if (ungroupedSeen || seen.includes(groupId)) return false;
    seen.push(groupId);
  }
  const titles = seen.map(titleOf);
  return titles.every((title, i) => i === 0 || (titles[i - 1] || "").localeCompare(title || "") <= 0);
}

export const ERROR_LOG_LIMIT = 200;

export interface ErrorReport { message: string; source: string; stack?: string | null; version?: string }

// Adds one error to the log: repeats of the same message from the same source become one
// entry with a count; newest first; capped so the file stays small.
export function addToErrorLog(log: ErrorEntry[], { message, source, stack = null, version }: ErrorReport, now: string, limit = ERROR_LOG_LIMIT): ErrorEntry[] {
  const known = log.find((entry) => entry.message === message && entry.source === source);
  if (known) {
    const updated: ErrorEntry = { ...known, count: known.count + 1, lastSeen: now, version, stack: stack || known.stack };
    return [updated, ...log.filter((entry) => entry !== known)];
  }
  return [{ message, source, stack, version, count: 1, firstSeen: now, lastSeen: now }, ...log].slice(0, limit);
}

export type SavedFilter = "all" | "incognito" | "regular";
export interface SavedUrl { url: string; title: string; incognito: boolean; regular: boolean }

// Every URL saved in any session, once each (same canonical form as duplicate-tab removal),
// sorted alphabetically. `incognito`/`regular` say which kinds of window it was saved from.
// filter: "all" | "incognito" (saved from any incognito window) | "regular" (never saved from one),
// so the two filters split the list with no overlap.
export function savedUrls(sessions: Pick<Session, "windows">[], filter: SavedFilter = "all", stripTracking = true): SavedUrl[] {
  const byUrl = new Map<string, SavedUrl>();
  for (const session of sessions) for (const win of session.windows) for (const tab of win.tabs) {
    if (!isWebUrl(tab.url)) continue;
    const url = canonicalUrl(tab.url, stripTracking);
    const entry = byUrl.get(url) || { url, title: tab.title || url, incognito: false, regular: false };
    entry[win.incognito ? "incognito" : "regular"] = true;
    byUrl.set(url, entry);
  }
  return [...byUrl.values()]
    .filter((e) => filter === "all" || (filter === "incognito" ? e.incognito : !e.incognito))
    .sort((a, b) => a.url.localeCompare(b.url));
}

// Chrome's own tab switching skips tabs inside collapsed groups; this steps through every tab in strip order, wrapping.
export function adjacentTabId(tabs: (TabLike & { id?: number; index: number })[], activeId: number | undefined, step: number): number | null {
  const ordered = [...tabs].sort((a, b) => a.index - b.index);
  const at = ordered.findIndex((tab) => tab.id === activeId);
  if (at < 0 || ordered.length < 2) return null;
  return ordered[(((at + step) % ordered.length) + ordered.length) % ordered.length]?.id ?? null;
}
