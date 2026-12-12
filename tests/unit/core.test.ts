import { test } from "bun:test";
import assert from "node:assert/strict";
import {
  DEFAULTS, canonicalUrl, groupLabel, groupTitle, chooseDuplicateKeeper, isFocusScheduleActive,
  addToErrorLog, groupsInOrder, mergePlan, savedUrls, upgradeFocusDefaults, normalizeFocusDomains, restrictedDomainForUrl, focusLimitExceeded, normalizeFocusLimit, removeSavedUrls,
  type ErrorEntry, type MergeStep, type WindowLike
} from "../../src/core";
import { sessionsToCsv } from "../../src/export";
import { parseFlags } from "../../src/flags";
import { reloadReason } from "../../src/self-update";

test("domain and subdomain labels", () => {
  assert.equal(groupLabel("https://mail.google.com/a", "domain"), "google.com");
  assert.equal(groupLabel("https://mail.google.com/a", "subdomain"), "mail.google.com");
  assert.equal(groupLabel("https://news.bbc.co.uk/a", "domain"), "bbc.co.uk");
});
test("recognized domains use compact group symbols with a domain fallback", () => {
  assert.equal(groupTitle("https://x.com/openai", "domain", true), "𝕏");
  assert.equal(groupTitle("https://www.youtube.com/watch?v=1", "domain", true), "▶");
  assert.equal(groupTitle("https://example.com/a", "domain", true), "example.com");
  assert.equal(groupTitle("https://x.com/openai", "domain", false), "x.com");
});
test("canonical URL removes fragments, tracking and trailing slash", () => {
  assert.equal(canonicalUrl("https://www.Example.com/a/?utm_source=x&b=2#top"), "https://example.com/a?b=2");
});
test("duplicate keeper prioritizes protected then active", () => {
  assert.equal(chooseDuplicateKeeper([{ id:1, active:true }, { id:2, pinned:true }], { protectPinned:true, protectAudible:true }).id, 2);
  assert.equal(chooseDuplicateKeeper([{ id:1, active:true }, { id:2 }], { protectPinned:true, protectAudible:true }).id, 1);
});
test("session CSV export escapes commas and quotes", () => {
  const sessions = [{ id:"s1", name:'Work, "Today"', createdAt:0, windows:[{ tabs:[{ title:"One", url:"https://example.com/a,b", pinned:true, muted:false, group:"example.com" }] }] }];
  const csv = sessionsToCsv(sessions);
  assert.match(csv, /"Work, ""Today"""/); assert.match(csv, /"https:\/\/example.com\/a,b"/);
});
test("focus schedule includes its start, excludes its end, and honors selected days", () => {
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 26, 8, 59), "09:00", "17:00", [1]), false);
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 26, 9, 0), "09:00", "17:00", [1]), true);
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 26, 16, 59), "09:00", "17:00", [1]), true);
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 26, 17, 0), "09:00", "17:00", [1]), false);
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 27, 10, 0), "09:00", "17:00", [1]), false);
});
test("overnight focus hours attribute the after-midnight segment to the starting day", () => {
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 26, 22, 0), "22:00", "06:00", [1]), true);
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 27, 5, 59), "22:00", "06:00", [1]), true);
  assert.equal(isFocusScheduleActive(new Date(2026, 9, 27, 6, 0), "22:00", "06:00", [1]), false);
});
test("focus domains normalize safely and include subdomains", () => {
  assert.deepEqual(normalizeFocusDomains("www.Reddit.com\nhttps://youtube.com/watch\nreddit.com"), ["reddit.com", "youtube.com"]);
  assert.equal(restrictedDomainForUrl("https://old.reddit.com/r/test", ["reddit.com"]), "reddit.com");
  assert.equal(restrictedDomainForUrl("https://notreddit.com/", ["reddit.com"]), null);
});

test("merge plan merges like with like: regular into regular, incognito into incognito", () => {
  const windows = [{ id: 1, incognito: false }, { id: 2, incognito: false }, { id: 3, incognito: true }, { id: 4, incognito: true }, { id: 5 }];
  const ids = (plan: MergeStep<WindowLike>[]) => plan.map((p) => [p.targetId, p.sources.map((w) => w.id)]);
  assert.deepEqual(ids(mergePlan(windows, windows[1]!)), [[2, [1, 5]], [3, [4]]]);
  assert.deepEqual(ids(mergePlan(windows, windows[3]!)), [[4, [3]], [1, [2, 5]]]);
  assert.deepEqual(ids(mergePlan([{ id: 1 }, { id: 2, incognito: true }], { id: 1 })), []);
});

test("error log merges repeats into one counted entry, newest first, capped", () => {
  let log: ErrorEntry[] = [];
  log = addToErrorLog(log, { message: "A", source: "bg", version: "1" }, "t1");
  log = addToErrorLog(log, { message: "B", source: "bg", version: "1" }, "t2");
  log = addToErrorLog(log, { message: "A", source: "bg", version: "2" }, "t3");
  assert.deepEqual(log.map((e) => [e.message, e.count, e.firstSeen, e.lastSeen, e.version]), [["A", 2, "t1", "t3", "2"], ["B", 1, "t2", "t2", "1"]]);
  assert.equal(addToErrorLog(log, { message: "A", source: "page", version: "2" }, "t4").length, 3);
  assert.deepEqual(addToErrorLog(log, { message: "C", source: "bg" }, "t5", 2).map((e) => e.message), ["C", "A"]);
});

test("groups are in order only when alphabetical, contiguous, and before ungrouped tabs", () => {
  const title = (id: number) => ({ 1: "a", 2: "b" })[id];
  const strip = (...ids: (number | "p")[]) => ids.map((g) => (g === "p" ? { pinned: true, groupId: -1 } : { groupId: g }));
  assert.equal(groupsInOrder(strip("p", 1, 1, 2, -1), title), true);
  assert.equal(groupsInOrder(strip(2, 1, -1), title), false);
  assert.equal(groupsInOrder(strip(1, -1, 2), title), false);
  assert.equal(groupsInOrder(strip(1, 2, 1), title), false);
});

test("old default 9-5 weekday schedule moves to on/all-day/every-day; customized ones are kept", () => {
  const old = { focusLimitEnabled: false, focusStart: "09:00", focusEnd: "17:00", focusDays: [1, 2, 3, 4, 5], groupingMode: "subdomain" as const };
  assert.deepEqual(upgradeFocusDefaults(old), { ...old, focusLimitEnabled: DEFAULTS.focusLimitEnabled, focusStart: "00:00", focusEnd: "00:00", focusDays: [0, 1, 2, 3, 4, 5, 6] });
  assert.deepEqual(upgradeFocusDefaults({ ...old, focusLimitEnabled: true }), { ...old, focusLimitEnabled: true, focusStart: "00:00", focusEnd: "00:00", focusDays: [0, 1, 2, 3, 4, 5, 6] });
  const custom = { ...old, focusEnd: "18:00" };
  assert.equal(upgradeFocusDefaults(custom), custom);
  assert.equal(upgradeFocusDefaults(undefined), undefined);
});

test("saved URLs are deduplicated, sorted, and split by incognito: Regular never includes an incognito URL", () => {
  const sessions = [
    { windows: [{ incognito: true, tabs: [{ url: "https://b.com/x?utm_source=1#top" }, { url: "https://a.com/" }] }] },
    { windows: [{ tabs: [{ url: "https://b.com/x" }, { url: "https://c.com/" }, { url: "chrome://settings" }] }] }
  ];
  const all = savedUrls(sessions);
  assert.deepEqual(all.map((e) => [e.url, e.incognito, e.regular]), [
    ["https://a.com/", true, false], ["https://b.com/x", true, true], ["https://c.com/", false, true]
  ]);
  assert.deepEqual(savedUrls(sessions, "incognito").map((e) => e.url), ["https://a.com/", "https://b.com/x"]);
  assert.deepEqual(savedUrls(sessions, "regular").map((e) => e.url), ["https://c.com/"]);
});

test("focus limit counts every tab on the domain, including audible, pinned, and still-loading ones", () => {
  const domains = ["youtube.com"];
  const yt = (id: number, extra: object = {}) => ({ id, url: `https://www.youtube.com/watch?v=${id}`, ...extra });
  const held = [yt(1, { audible: true }), yt(2, { pinned: true }), { id: 3, url: "", pendingUrl: "https://m.youtube.com/x" }];
  assert.equal(focusLimitExceeded(yt(4), undefined, [...held, yt(4)], domains), "youtube.com");
  assert.equal(focusLimitExceeded(yt(4), null, held.slice(0, 2), domains), null);
  assert.equal(focusLimitExceeded(yt(4), "youtube.com", [...held, yt(5)], domains), null);
  assert.equal(focusLimitExceeded({ id: 4, url: "https://example.com" }, null, held, domains), null);
});

test("self-update reloads for a newer folder, or for code that is not the folder's version, never otherwise", () => {
  assert.equal(reloadReason("2.7.0", "2.6.1", "2.6.1"), "folder-updated");
  assert.equal(reloadReason("2.7.0", "2.7.0", "2.6.1"), "stale-code");
  assert.equal(reloadReason("2.7.0", "2.7.0", undefined), "stale-code");
  assert.equal(reloadReason("2.7.0", "2.7.0", "2.7.0"), null);
  assert.equal(reloadReason("2.7.0", "2.7.0", null), null);
  assert.equal(reloadReason(undefined, "2.7.0", "2.6.1"), null);
});

test("feature flags parse strictly: a typo or a non-boolean fails the build instead of shipping the default", () => {
  assert.deepEqual(parseFlags(undefined), {});
  assert.deepEqual(parseFlags(" focusLimitEnabled = true , dedupeOnNavigate=false"), { focusLimitEnabled: true, dedupeOnNavigate: false });
  assert.throws(() => parseFlags("focusLimitEnabeld=true"), /Unknown feature flag/);
  assert.throws(() => parseFlags("focusLimitEnabled=yes"), /must be true or false/);
});

test("focus limit follows the configured number and falls back safely on bad stored values", () => {
  const domains = ["youtube.com"];
  const yt = (id: number) => ({ id, url: `https://www.youtube.com/watch?v=${id}` });
  const open = [yt(1), yt(2), yt(3), yt(4), yt(5)];
  assert.equal(focusLimitExceeded(yt(6), undefined, [...open, yt(6)], domains, 5), "youtube.com");
  assert.equal(focusLimitExceeded(yt(5), undefined, open, domains, 5), null);
  assert.equal(focusLimitExceeded(yt(2), undefined, [yt(1), yt(2)], domains, 1), "youtube.com");
  assert.deepEqual([5, "7", 2.9, 0, -3, "x", null, undefined, 500].map(normalizeFocusLimit), [5, 7, 2, 3, 3, 3, 3, 3, 50]);
});

test("clearing saved URLs removes what the filter lists everywhere, then drops emptied windows and sessions", () => {
  const sessions = [
    { id: "a", name: "A", createdAt: 1, windows: [{ incognito: true, tabs: [{ url: "https://zeta.example/p?utm_source=x" }, { url: "https://alpha.example/" }] }] },
    { id: "b", name: "B", createdAt: 2, windows: [{ tabs: [{ url: "https://zeta.example/p" }, { url: "https://mid.example/" }, { url: "chrome://settings" }] }] }
  ];
  assert.deepEqual(removeSavedUrls(sessions, "all"), [{ id: "b", name: "B", createdAt: 2, windows: [{ tabs: [{ url: "chrome://settings" }] }] }]);
  assert.deepEqual(removeSavedUrls(sessions, "incognito").map((s) => s.id), ["b"]);
  assert.deepEqual(removeSavedUrls(sessions, "incognito")[0]!.windows[0]!.tabs.map((t) => t.url), ["https://mid.example/", "chrome://settings"]);
  assert.deepEqual(removeSavedUrls(sessions, "regular").map((s) => s.id), ["a", "b"]);
  assert.equal(removeSavedUrls([], "all").length, 0);
  const withEmpties = [{ id: "e", name: "E", createdAt: 3, windows: [] }, { id: "f", name: "F", createdAt: 4, windows: [{ tabs: [] }, { tabs: [{ url: "https://mid.example/" }] }] }];
  assert.deepEqual(removeSavedUrls(withEmpties, "all"), [{ id: "e", name: "E", createdAt: 3, windows: [] }, { id: "f", name: "F", createdAt: 4, windows: [{ tabs: [] }] }]);
  assert.equal(removeSavedUrls(withEmpties, "all", true, ["https://other.example/"]), withEmpties);
  assert.deepEqual(removeSavedUrls(sessions, "all", true, ["https://alpha.example/"])[0]!.windows[0]!.tabs.map((t) => t.url), ["https://zeta.example/p?utm_source=x"]);
  assert.deepEqual(removeSavedUrls(sessions, "incognito", false)[0]!.windows[0]!.tabs.map((t) => t.url), ["https://zeta.example/p", "https://mid.example/", "chrome://settings"]);
});
