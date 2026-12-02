import { expect, test } from "bun:test";
import { catalogLines, firstJsonObject, parseAskReply, parseDigestReply, pruneDigest, tabList, type Digest } from "../src/tab-reading/core.ts";

test("digest replies survive prose, code fences, and trailing braces; bad fields are dropped", () => {
  expect(firstJsonObject('Sure!\n```json\n{"gist":"A {nested} title","kind":"news"}\n```\nHope that helps }')).toEqual({ gist: "A {nested} title", kind: "news" });
  expect(parseDigestReply('{"gist":"  Port strike talks resume  ","kind":"blog","topics":["ports",3,"labor",""]}'))
    .toEqual({ gist: "Port strike talks resume", kind: "other", topics: ["ports", "labor"] });
  expect(parseDigestReply('{"kind":"news"}')).toBeNull();
  expect(parseDigestReply("no json here")).toBeNull();
});

test("tab list folds duplicate URLs into one entry led by the most recently viewed tab", () => {
  const tabs = [
    { id: 1, url: "https://news.example.com/story?utm_source=x", title: "Story (old)", lastAccessed: 10 },
    { id: 2, url: "https://example.org/docs", title: "Docs", lastAccessed: 30 },
    { id: 3, url: "https://www.news.example.com/story#comments", title: "Story", lastAccessed: 20 },
    { id: 4, url: "chrome://settings", title: "Settings", lastAccessed: 40 },
    { id: 5, url: "https://secret.example.com", title: "Private", incognito: true, lastAccessed: 50 }
  ];
  const digest = { "https://news.example.com/story": { title: "Story", readAt: 1, gist: "A story", kind: "news", topics: [] } as Digest };
  const entries = tabList(tabs, digest);
  expect(entries.map((e) => [e.key, e.tabIds])).toEqual([["https://example.org/docs", [2]], ["https://news.example.com/story", [3, 1]]]);
  expect(entries[1]).toMatchObject({ title: "Story", digest: { gist: "A story" } });
});

test("pruning keeps every open page's digest and fills the rest with the most recently read", () => {
  const d = (readAt: number) => ({ title: "", readAt, gist: "g", kind: "other", topics: [] }) as Digest;
  const digest = { open1: d(1), open2: d(2), closedOld: d(3), closedNew: d(9) };
  expect(Object.keys(pruneDigest(digest, ["open1", "open2"], 3)).sort()).toEqual(["closedNew", "open1", "open2"]);
  expect(Object.keys(pruneDigest(digest, ["open1", "open2"], 1)).sort()).toEqual(["open1", "open2"]);
});

test("ask replies map 1-based page numbers to pages, dropping bad, repeated, and extra picks", () => {
  const entries = Array.from({ length: 8 }, (_, i) => ({ key: `k${i + 1}`, url: `https://e.com/${i + 1}`, title: `T${i + 1}`, tabIds: [i + 1], lastAccessed: 0, digest: null }));
  const { answer, matches } = parseAskReply('{"answer":" Probably these. ","tabs":[3,"2",3,0,99,1.5,4,5,6,7,8]}', entries);
  expect(answer).toBe("Probably these.");
  expect(matches.map((m) => m.key)).toEqual(["k3", "k2", "k4", "k5", "k6"]);
  expect(parseAskReply("I couldn't find it.", entries)).toEqual({ answer: "I couldn't find it.", matches: [] });
});

test("catalog lines number pages in list order and include only what is known", () => {
  const now = 10 * 60000;
  const lines = catalogLines([
    { key: "a", url: "https://www.news.example.com/s", title: "Strike", tabIds: [1, 2], lastAccessed: now - 5 * 60000,
      digest: { title: "Strike", readAt: 1, gist: "Port strike talks resume", kind: "news", topics: ["ports"] } },
    { key: "b", url: "https://docs.example.org/x", title: "Docs", tabIds: [3], lastAccessed: 0, digest: null }
  ], now);
  expect(lines).toEqual([
    "[1] Strike — news.example.com — news — Port strike talks resume (ports) — viewed 5 min ago — open in 2 tabs",
    "[2] Docs — docs.example.org"
  ]);
});
