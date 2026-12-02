// Pure logic for tab reading: Claude reads each open page once and Tabby keeps a short digest per canonical URL.
import { canonicalUrl, isWebUrl } from "../../extension/core.js";

export const PAGE_KINDS = ["article", "news", "docs", "code", "video", "shopping", "social", "search", "app", "other"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];
export const DIGEST_LIMIT = 500;

export interface PageText { url: string; title: string; description: string; text: string }
export interface Digest { title: string; readAt: number; gist: string | null; kind: PageKind | null; topics: string[]; unreadable?: boolean }
export type DigestStore = Record<string, Digest>;
export interface TabLike { id?: number; url?: string; title?: string; incognito?: boolean; lastAccessed?: number }
export interface TabEntry { key: string; url: string; title: string; tabIds: number[]; lastAccessed: number; digest: Digest | null }

export const DIGEST_SYSTEM = `You read one web page and describe it for a person who will later look for it from a vague memory.
Reply with JSON only: {"gist": "<one sentence, at most 25 words, saying what the page is about>", "kind": "<one of: ${PAGE_KINDS.join(", ")}>", "topics": ["<2 to 5 short topic words>"]}`;

// Gemini Nano follows this schema exactly; Claude is asked for the same shape in the system prompt.
export const DIGEST_SCHEMA = {
  type: "object",
  properties: {
    gist: { type: "string" },
    kind: { type: "string", enum: [...PAGE_KINDS] },
    topics: { type: "array", items: { type: "string" }, maxItems: 5 }
  },
  required: ["gist", "kind", "topics"]
};

export type PageReader = "nano" | "claude";

// Pages per pass, read one at a time. Gemini Nano runs on this computer, so it gets a gentler pace.
export const READ_LIMITS: Record<PageReader, { tick: number; now: number }> = {
  nano: { tick: 4, now: 10 },
  claude: { tick: 8, now: 50 }
};

// transient: try again on a later pass (network, rate limit, model still downloading).
// pageOnly: this one page failed (too long, unsupported language); mark it and move on.
// Otherwise the user has to fix something (API key, model availability) before any page can be read.
export class ReaderError extends Error {
  constructor(message: string, readonly transient = false, readonly pageOnly = false) { super(message); }
}

export function digestRequest({ url, title, description, text }: PageText): string {
  return [`URL: ${url}`, `Title: ${title}`, description ? `Description: ${description}` : "", `Text:\n${text || "(no readable text)"}`]
    .filter(Boolean).join("\n");
}

// Models sometimes wrap JSON in prose or code fences: take the first parseable JSON object.
export function firstJsonObject(text = ""): Record<string, unknown> | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  for (let end = text.lastIndexOf("}"); end > start; end = text.lastIndexOf("}", end - 1)) {
    try {
      const value: unknown = JSON.parse(text.slice(start, end + 1));
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {}
  }
  return null;
}

// Keeps only well-formed fields; a reply without a usable gist is no digest at all.
export function parseDigestReply(text: string): Pick<Digest, "gist" | "kind" | "topics"> | null {
  const raw = firstJsonObject(text) || {};
  const gist = typeof raw.gist === "string" ? raw.gist.trim().slice(0, 300) : "";
  if (!gist) return null;
  const kind = PAGE_KINDS.includes(raw.kind as PageKind) ? (raw.kind as PageKind) : "other";
  const topics = Array.isArray(raw.topics)
    ? raw.topics.filter((t): t is string => typeof t === "string" && t.trim() !== "").map((t) => t.trim().slice(0, 40)).slice(0, 5)
    : [];
  return { gist, kind, topics };
}

// Open regular-window web tabs, one entry per canonical URL (duplicates folded together), newest viewed first.
// Within an entry the most recently viewed tab comes first, so focusing the entry lands on the tab last used.
export function tabList(tabs: TabLike[], digest: DigestStore = {}, stripTracking = true): TabEntry[] {
  const byUrl = new Map<string, TabEntry>();
  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url || !isWebUrl(tab.url) || tab.incognito) continue;
    const key = canonicalUrl(tab.url, stripTracking);
    const entry: TabEntry = byUrl.get(key) || { key, url: tab.url, title: tab.title || tab.url, tabIds: [], lastAccessed: -1, digest: digest[key] || null };
    const seen = tab.lastAccessed || 0;
    if (seen > entry.lastAccessed) {
      entry.tabIds.unshift(tab.id);
      Object.assign(entry, { lastAccessed: seen, url: tab.url, title: tab.title || tab.url });
    } else entry.tabIds.push(tab.id);
    byUrl.set(key, entry);
  }
  return [...byUrl.values()].sort((a, b) => b.lastAccessed - a.lastAccessed);
}

// Every digest for a page still open is kept; closed pages fill the rest of the limit, most recently read first.
export function pruneDigest(digest: DigestStore, openKeys: Iterable<string>, limit = DIGEST_LIMIT): DigestStore {
  const open = new Set(openKeys);
  const ranked = Object.entries(digest).sort(([ka, a], [kb, b]) => Number(open.has(kb)) - Number(open.has(ka)) || b.readAt - a.readAt);
  return Object.fromEntries(ranked.slice(0, Math.max(limit, [...open].filter((k) => k in digest).length)));
}
