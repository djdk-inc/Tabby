// Property tests: invariants that must hold for any input, checked on thousands of seeded random
// inputs (including garbage). A failure prints the seed; rerun with TABBY_SEED=<seed> to reproduce.
import { expect, test } from "bun:test";
import {
  addToErrorLog, adjacentTabId, canonicalUrl, focusLimitExceeded, groupLabel, groupTitle, groupsInOrder,
  isFocusScheduleActive, mergePlan, normalizeFocusDomains, restrictedDomainForUrl, savedUrls, type ErrorEntry
} from "../../src/core";

const SEED = Number(process.env.TABBY_SEED) || Date.now() % 2_147_483_647;
const RUNS = Number(process.env.TABBY_PROPERTY_RUNS) || 2000;
function rng(seed: number) {
  let s = seed;
  const next = () => { s = (s * 48271) % 2_147_483_647; return s / 2_147_483_647; };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
  return { int, pick, bool: () => next() < 0.5 };
}
function property(name: string, body: (r: ReturnType<typeof rng>, i: number) => void) {
  test(name, () => {
    const r = rng(SEED);
    for (let i = 0; i < RUNS; i++) {
      try { body(r, i); } catch (error) { throw new Error(`${(error as Error).message}\n  (seed ${SEED}, run ${i}; reproduce with TABBY_SEED=${SEED})`); }
    }
  });
}

const HOSTS = ["example.com", "WWW.Example.com", "mail.google.com", "news.bbc.co.uk", "a.b.c.d.e.org", "localhost", "127.0.0.1", "[::1]", "x.com", "m.youtube.com", "xn--bcher-kva.example", "sub.github.io"];
const JUNK = ["", " ", "https://", "http://", "https:///x", "javascript:alert(1)", "chrome://settings", "about:blank", "file:///etc/passwd", "data:text/html,hi", "https://[bad", "http://%zz", "HTTPS://EXAMPLE.COM", "ftp://example.com", "https://exa mple.com/"];
function randomUrl(r: ReturnType<typeof rng>): string {
  if (r.int(6) === 0) return r.pick(JUNK);
  const host = r.pick(HOSTS) + (r.int(4) === 0 ? `:${1 + r.int(65535)}` : "");
  const path = r.pick(["", "/", "/a", "/a/", "/a//", "/A/b/c", "/%E2%9C%93", "/ü"]);
  const params = Array.from({ length: r.int(4) }, () => `${r.pick(["utm_source", "utm_medium", "fbclid", "gclid", "v", "q", "page", "UTM_CAMPAIGN"])}=${r.int(100)}`);
  return `${r.pick(["http", "https", "HTTPS"])}://${host}${path}${params.length ? `?${params.join("&")}` : ""}${r.bool() ? `#${r.int(9)}` : ""}`;
}

property("canonicalUrl never throws and is idempotent", (r) => {
  const url = randomUrl(r), strip = r.bool();
  const once = canonicalUrl(url, strip);
  expect(canonicalUrl(once, strip)).toBe(once);
});

property("canonical URLs never keep a fragment or a tracking parameter", (r) => {
  const canon = canonicalUrl(randomUrl(r), true);
  if (!/^https?:\/\//i.test(canon) || canon === "https://" ) return;
  expect(canon).not.toMatch(/#/);
  expect(canon).not.toMatch(/[?&](utm_[a-z]+|fbclid|gclid)=/i);
});

property("a domain group label is always a suffix of the subdomain label; labels never throw", (r) => {
  const url = randomUrl(r);
  const domain = groupLabel(url, "domain"), sub = groupLabel(url, "subdomain");
  expect(domain === null).toBe(sub === null);
  if (domain && sub) expect(sub === domain || sub.endsWith(`.${domain}`)).toBe(true);
  expect(() => groupTitle(url, r.bool() ? "domain" : "subdomain", r.bool())).not.toThrow();
});

property("duplicates (canonically equal URLs) always land in the same group", (r) => {
  const a = randomUrl(r);
  const b = a.replace(/#.*$/, "") + "#other";
  if (canonicalUrl(a) !== canonicalUrl(b)) return;
  expect(groupLabel(b)).toBe(groupLabel(a));
});

property("a host under a limited domain is limited; a look-alike is not", (r) => {
  const domain = r.pick(["reddit.com", "youtube.com", "x.com", "example.co.uk"]);
  const sub = r.pick(["", "www.", "old.", "a.b."]);
  expect(restrictedDomainForUrl(`https://${sub}${domain}/p`, [domain])).toBe(domain);
  expect(restrictedDomainForUrl(`https://not${domain}/p`, [domain])).toBe(null);
  expect(restrictedDomainForUrl(`https://${domain}.evil.test/p`, [domain])).toBe(null);
});

property("normalizeFocusDomains never throws, dedupes, and returns bare lowercase hosts", (r) => {
  const input = Array.from({ length: r.int(6) }, () => r.pick([...HOSTS, ...JUNK, "https://www.Reddit.com/r/x", "reddit.com", "  YouTube.com  "]));
  const out = normalizeFocusDomains(r.bool() ? input : input.join(r.pick(["\n", ",", " "])));
  expect(new Set(out).size).toBe(out.length);
  for (const d of out) { expect(d).toBe(d.toLowerCase()); expect(d).not.toMatch(/[/\s]|^www\./); }
});

property("the focus limit never closes a tab when fewer than 3 others hold its domain, and never for in-domain browsing", (r) => {
  const domains = ["youtube.com"];
  const tabs = Array.from({ length: r.int(8) }, (_, i) => ({ id: i + 1, url: r.bool() ? `https://youtube.com/${i}` : randomUrl(r), pinned: r.bool(), audible: r.bool() }));
  const tab = { id: 99, url: "https://www.youtube.com/new" };
  const holding = tabs.filter((t) => restrictedDomainForUrl(t.url, domains) === "youtube.com").length;
  expect(focusLimitExceeded(tab, null, [tab, ...tabs], domains)).toBe(holding >= 3 ? "youtube.com" : null);
  expect(focusLimitExceeded(tab, "youtube.com", [tab, ...tabs], domains)).toBe(null);
});

property("schedule: never throws; equal start and end is active all day on selected days", (r) => {
  const now = new Date(2026, r.int(12), 1 + r.int(28), r.int(24), r.int(60));
  const days = [0, 1, 2, 3, 4, 5, 6].filter(() => r.bool());
  const t = `${String(r.int(24)).padStart(2, "0")}:${String(r.int(60)).padStart(2, "0")}`;
  expect(isFocusScheduleActive(now, t, t, days)).toBe(days.includes(now.getDay()));
  expect(() => isFocusScheduleActive(r.pick([now, NaN, "garbage", 0]), r.pick(["25:00", "9", "", t]), r.pick(["x", t]), r.pick([days, null, "1,2"]))).not.toThrow();
});

property("stepping through tabs visits every tab and wraps back to the start", (r) => {
  const n = 1 + r.int(12);
  const tabs = Array.from({ length: n }, (_, i) => ({ id: 100 + i, index: i })).sort(() => (r.bool() ? 1 : -1));
  const start = 100 + r.int(n), step = r.bool() ? 1 : -1;
  if (n < 2) { expect(adjacentTabId(tabs, start, step)).toBe(null); return; }
  const seen = new Set<number>(); let at: number = start;
  for (let i = 0; i < n; i++) { at = adjacentTabId(tabs, at, step)!; seen.add(at); }
  expect(at).toBe(start); expect(seen.size).toBe(n);
  expect(adjacentTabId(tabs, adjacentTabId(tabs, start, 1)!, -1)).toBe(start);
});

property("merge plan never mixes incognito and regular windows and moves each other window exactly once", (r) => {
  const windows = Array.from({ length: 1 + r.int(7) }, (_, i) => ({ id: i + 1, incognito: r.bool() }));
  const target = r.pick(windows);
  const plan = mergePlan(windows, target);
  const moved = plan.flatMap((p) => p.sources.map((w) => w.id));
  expect(new Set(moved).size).toBe(moved.length);
  for (const step of plan) {
    const into = windows.find((w) => w.id === step.targetId)!;
    for (const w of step.sources) expect(w.incognito).toBe(into.incognito);
  }
  expect(moved).not.toContain(target.id);
  const modes = new Set(windows.map((w) => w.incognito));
  expect(moved.length).toBe(windows.length - modes.size);
});

property("groupsInOrder accepts exactly the strips that are pinned, then sorted contiguous groups, then ungrouped", (r) => {
  const titles = ["a", "b", "c", "d"];
  const groups = titles.filter(() => r.bool()).map((t, i) => ({ id: i + 1, t, size: 1 + r.int(3) }));
  const pinned = Array.from({ length: r.int(3) }, () => ({ pinned: true, groupId: -1 }));
  const grouped = groups.flatMap((g) => Array.from({ length: g.size }, () => ({ groupId: g.id })));
  const loose = Array.from({ length: r.int(3) }, () => ({ groupId: -1 }));
  const titleOf = (id: number) => groups.find((g) => g.id === id)?.t;
  expect(groupsInOrder([...pinned, ...grouped, ...loose], titleOf)).toBe(true);
  if (groups.length >= 2) expect(groupsInOrder([...pinned, ...grouped.slice().reverse(), ...loose], titleOf)).toBe(grouped.every((g) => g.groupId === grouped[0]!.groupId));
  if (loose.length && grouped.length) expect(groupsInOrder([...pinned, ...loose, ...grouped], titleOf)).toBe(false);
});

property("saved URL filters split the full list with no overlap", (r) => {
  const windows = Array.from({ length: 1 + r.int(4) }, () => ({ incognito: r.bool(), tabs: Array.from({ length: r.int(5) }, () => ({ url: randomUrl(r) })) }));
  const all = savedUrls([{ windows }]).map((e) => e.url);
  const inc = savedUrls([{ windows }], "incognito").map((e) => e.url);
  const reg = savedUrls([{ windows }], "regular").map((e) => e.url);
  expect([...inc, ...reg].sort()).toEqual([...all].sort());
  expect(inc.filter((u) => reg.includes(u))).toEqual([]);
  expect(all).toEqual([...all].sort((a, b) => a.localeCompare(b)));
});

property("error log stays capped, keeps one entry per message and source, and counts every report", (r) => {
  let log: ErrorEntry[] = []; const limit = 1 + r.int(10); let reports = 0;
  for (let i = 0; i < r.int(40); i++) { log = addToErrorLog(log, { message: r.pick(["A", "B", "C", "D"]), source: r.pick(["bg", "page"]), version: "1" }, `t${i}`, limit); reports++; }
  expect(log.length).toBeLessThanOrEqual(limit);
  expect(new Set(log.map((e) => `${e.source}|${e.message}`)).size).toBe(log.length);
  if (log.length < limit) expect(log.reduce((n, e) => n + e.count, 0)).toBe(reports);
});
