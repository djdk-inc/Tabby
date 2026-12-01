// Eval corpus: what Tabby *should* decide for realistic inputs, written as the user would judge it.
// Expected values describe correct behavior, not current behavior: cases Tabby gets wrong today
// stay in the corpus (marked in baseline.json) so the score shows real quality, and fixing one
// shows up as an improvement. Add a case whenever a user reports a wrong grouping, a duplicate
// that wasn't removed, or a tab the focus limit got wrong.
import type { GroupingMode, SavedWindow, TabLike } from "../src/core";

export interface GroupingCase { kind: "grouping"; name: string; url: string; mode: GroupingMode; icons?: boolean; expected: string | null }
export interface DedupeCase { kind: "dedupe"; name: string; a: string; b: string; stripTracking?: boolean; same: boolean }
export interface FocusCase { kind: "focus"; name: string; tab: TabLike; prior: string | null | undefined; others: TabLike[]; domains: string[]; expected: string | null }
export interface ScheduleCase { kind: "schedule"; name: string; at: [number, number, number, number, number]; start: string; end: string; days: number[]; expected: boolean }
export interface SavedCase { kind: "saved"; name: string; windows: SavedWindow[]; filter: "all" | "incognito" | "regular"; expected: string[] }
export type EvalCase = GroupingCase | DedupeCase | FocusCase | ScheduleCase | SavedCase;

const g = (name: string, url: string, expected: string | null, mode: GroupingMode = "domain", icons = false): GroupingCase =>
  ({ kind: "grouping", name, url, mode, icons, expected });
const d = (name: string, a: string, b: string, same: boolean, stripTracking = true): DedupeCase =>
  ({ kind: "dedupe", name, a, b, same, stripTracking });
const yt = (id: number, extra: Partial<TabLike> = {}): TabLike => ({ id, url: `https://www.youtube.com/watch?v=${id}`, ...extra });

export const cases: EvalCase[] = [
  // Grouping: which group a tab lands in.
  g("plain domain", "https://example.com/a", "example.com"),
  g("www is dropped", "https://www.example.com/", "example.com"),
  g("uppercase host", "https://WWW.Example.COM/", "example.com"),
  g("subdomain folds into domain", "https://mail.google.com/mail/u/0", "google.com"),
  g("deep subdomain folds into domain", "https://a.b.c.example.com/", "example.com"),
  g("subdomain mode keeps the full host", "https://mail.google.com/", "mail.google.com", "subdomain"),
  g("co.uk is one suffix", "https://news.bbc.co.uk/sport", "bbc.co.uk"),
  g("net.au is one suffix", "https://www.abc.net.au/news", "abc.net.au"),
  g("co.jp is one suffix", "https://www.yahoo.co.jp/", "yahoo.co.jp"),
  g("port does not split a group", "https://example.com:8443/x", "example.com"),
  g("localhost stays localhost", "http://localhost:3000/", "localhost"),
  g("IPv4 is its own group", "http://192.168.1.10:8080/", "192.168.1.10"),
  g("IPv6 is its own group", "http://[::1]:8080/", "[::1]"),
  g("punycode host", "https://xn--bcher-kva.example/", "xn--bcher-kva.example"),
  g("chrome pages are not grouped", "chrome://settings", null),
  g("extension pages are not grouped", "chrome-extension://abc/popup.html", null),
  g("file URLs are not grouped", "file:///tmp/a.html", null),
  g("about:blank is not grouped", "about:blank", null),
  g("an unparseable URL is not grouped (and does not throw)", "https://", null),
  g("x.com shows its symbol", "https://x.com/home", "𝕏", "domain", true),
  g("twitter.com shares x.com's symbol", "https://twitter.com/home", "𝕏", "domain", true),
  g("youtube subdomain still gets its symbol", "https://m.youtube.com/", "▶", "domain", true),
  g("unknown site falls back to the domain", "https://news.ycombinator.com/", "ycombinator.com", "domain", true),
  g("each GitHub Pages site is its own group", "https://someone.github.io/project", "someone.github.io"),
  g("each Vercel app is its own group", "https://my-app.vercel.app/", "my-app.vercel.app"),
  g("gov.uk is one suffix", "https://www.gov.uk/browse", "gov.uk"),
  g("ac.uk is one suffix", "https://www.ox.ac.uk/", "ox.ac.uk"),
  g("co.in is one suffix", "https://www.example.co.in/", "example.co.in"),

  // Dedupe: whether two tabs are the same page.
  d("fragment differs", "https://example.com/a#top", "https://example.com/a#bottom", true),
  d("utm parameters differ", "https://example.com/a?utm_source=x", "https://example.com/a", true),
  d("fbclid and gclid", "https://example.com/a?fbclid=1&gclid=2", "https://example.com/a", true),
  d("parameter order", "https://example.com/a?b=2&a=1", "https://example.com/a?a=1&b=2", true),
  d("trailing slash on a path", "https://example.com/a/", "https://example.com/a", true),
  d("www vs bare host", "https://www.example.com/a", "https://example.com/a", true),
  d("host case", "https://EXAMPLE.com/a", "https://example.com/a", true),
  d("real parameter differs", "https://example.com/watch?v=1", "https://example.com/watch?v=2", false),
  d("path case differs", "https://example.com/A", "https://example.com/a", false),
  d("http vs https are different pages", "http://example.com/a", "https://example.com/a", false),
  d("tracking kept when stripping is off", "https://example.com/a?utm_source=x", "https://example.com/a", false, false),
  d("different subdomains", "https://a.example.com/", "https://b.example.com/", false),
  d("a timestamped link is kept apart (it points somewhere specific)", "https://www.youtube.com/watch?v=abc&t=30s", "https://www.youtube.com/watch?v=abc", false),

  // Focus limit: does this tab get closed? (limit 3)
  { kind: "focus", name: "fourth new tab closes", tab: yt(4), prior: undefined, others: [yt(1), yt(2), yt(3)], domains: ["youtube.com"], expected: "youtube.com" },
  { kind: "focus", name: "third new tab stays", tab: yt(3), prior: undefined, others: [yt(1), yt(2)], domains: ["youtube.com"], expected: null },
  { kind: "focus", name: "browsing within the domain is never limited", tab: yt(4), prior: "youtube.com", others: [yt(1), yt(2), yt(3)], domains: ["youtube.com"], expected: null },
  { kind: "focus", name: "a pinned tab counts", tab: yt(4), prior: null, others: [yt(1, { pinned: true }), yt(2), yt(3)], domains: ["youtube.com"], expected: "youtube.com" },
  { kind: "focus", name: "an audible tab counts", tab: yt(4), prior: null, others: [yt(1, { audible: true }), yt(2), yt(3)], domains: ["youtube.com"], expected: "youtube.com" },
  { kind: "focus", name: "a still-loading tab counts by where it is going", tab: yt(4), prior: null, others: [{ id: 1, url: "", pendingUrl: "https://youtube.com/" }, yt(2), yt(3)], domains: ["youtube.com"], expected: "youtube.com" },
  { kind: "focus", name: "subdomains count toward the parent", tab: { id: 4, url: "https://old.reddit.com/" }, prior: null, others: [1, 2, 3].map((id) => ({ id, url: `https://www.reddit.com/r/${id}` })), domains: ["reddit.com"], expected: "reddit.com" },
  { kind: "focus", name: "a look-alike domain is not limited", tab: { id: 4, url: "https://notreddit.com/" }, prior: null, others: [1, 2, 3].map((id) => ({ id, url: `https://reddit.com/${id}` })), domains: ["reddit.com"], expected: null },
  { kind: "focus", name: "other limited domains do not count", tab: yt(4), prior: null, others: [1, 2, 3].map((id) => ({ id, url: `https://x.com/${id}` })), domains: ["youtube.com", "x.com"], expected: null },
  { kind: "focus", name: "domains typed with www and a path still match", tab: yt(4), prior: null, others: [yt(1), yt(2), yt(3)], domains: ["https://www.YouTube.com/feed"], expected: "youtube.com" },
  { kind: "focus", name: "a tab moving between two limited domains is entering the new one", tab: yt(4), prior: "x.com", others: [yt(1), yt(2), yt(3)], domains: ["youtube.com", "x.com"], expected: "youtube.com" },

  // Focus schedule (Mon 26 Oct 2026 is a Monday).
  { kind: "schedule", name: "inside weekday hours", at: [2026, 9, 26, 10, 0], start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5], expected: true },
  { kind: "schedule", name: "start minute is included", at: [2026, 9, 26, 9, 0], start: "09:00", end: "17:00", days: [1], expected: true },
  { kind: "schedule", name: "end minute is excluded", at: [2026, 9, 26, 17, 0], start: "09:00", end: "17:00", days: [1], expected: false },
  { kind: "schedule", name: "weekend off", at: [2026, 9, 31, 10, 0], start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5], expected: false },
  { kind: "schedule", name: "equal times mean all day", at: [2026, 9, 26, 3, 0], start: "00:00", end: "00:00", days: [1], expected: true },
  { kind: "schedule", name: "overnight before midnight", at: [2026, 9, 26, 23, 30], start: "22:00", end: "06:00", days: [1], expected: true },
  { kind: "schedule", name: "overnight after midnight belongs to the start day", at: [2026, 9, 27, 5, 0], start: "22:00", end: "06:00", days: [1], expected: true },
  { kind: "schedule", name: "overnight morning of an unselected start day", at: [2026, 9, 26, 5, 0], start: "22:00", end: "06:00", days: [1], expected: false },
  { kind: "schedule", name: "no days selected is never active", at: [2026, 9, 26, 10, 0], start: "00:00", end: "00:00", days: [], expected: false },
  { kind: "schedule", name: "a malformed time is never active", at: [2026, 9, 26, 10, 0], start: "9am", end: "17:00", days: [1], expected: false },

  // Saved URLs list.
  { kind: "saved", name: "Regular never shows a URL saved from incognito", filter: "regular", windows: [{ incognito: true, tabs: [{ url: "https://a.com/" }] }, { tabs: [{ url: "https://a.com/#x" }, { url: "https://b.com/" }] }], expected: ["https://b.com/"] },
  { kind: "saved", name: "All lists each page once", filter: "all", windows: [{ tabs: [{ url: "https://a.com/?utm_source=z" }, { url: "https://a.com/" }, { url: "chrome://newtab" }] }], expected: ["https://a.com/"] },
  { kind: "saved", name: "Incognito shows anything saved from an incognito window", filter: "incognito", windows: [{ incognito: true, tabs: [{ url: "https://b.com/" }] }, { tabs: [{ url: "https://b.com/" }, { url: "https://c.com/" }] }], expected: ["https://b.com/"] }
];
