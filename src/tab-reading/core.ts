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

// ---- Asking: one question about all open tabs at once, answered from the deduplicated list and its gists. ----

export type Answerer = "nano" | "claude";
export const ASK_MAX_MATCHES = 5;

export const ASK_SYSTEM = `You help a person find and understand their open browser tabs. You get a numbered list of their open pages (title, site, kind, a one-line summary when one exists, and when they last looked at it) and a question that is often vague, like "that article about the news thing". Answer only from the list. Point to the pages that match, best first; if nothing fits, say so and point to none.
Reply with JSON only: {"answer": "<one to three short sentences>", "tabs": [<numbers of the matching pages, best first, at most ${ASK_MAX_MATCHES}>]}`;

export const ASK_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string" },
    tabs: { type: "array", items: { type: "integer" }, maxItems: ASK_MAX_MATCHES }
  },
  required: ["answer", "tabs"]
};

export function timeAgo(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

// One line per page, numbered from 1 in list order (most recently viewed first).
export function catalogLines(entries: TabEntry[], now: number): string[] {
  return entries.map((entry, i) => {
    const d = entry.digest;
    let site = entry.url;
    try { site = new URL(entry.url).hostname.replace(/^www\./, ""); } catch {}
    const parts = [`[${i + 1}] ${entry.title}`, site];
    if (d?.kind && d.kind !== "other") parts.push(d.kind);
    if (d?.gist) parts.push(d.topics.length ? `${d.gist} (${d.topics.join(", ")})` : d.gist);
    if (entry.lastAccessed > 0) parts.push(`viewed ${timeAgo(now - entry.lastAccessed)}`);
    if (entry.tabIds.length > 1) parts.push(`open in ${entry.tabIds.length} tabs`);
    return parts.join(" — ");
  });
}

export function askPrompt(lines: string[], question: string): string {
  return `Open pages:\n${lines.join("\n")}\n\nQuestion: ${question}`;
}

// Page numbers are 1-based into the list the model saw; anything out of range, repeated, or past the cap is dropped.
// A reply that isn't JSON is still shown as the answer, with no pages.
export function parseAskReply(text: string, entries: TabEntry[]): { answer: string; matches: TabEntry[] } {
  const raw = firstJsonObject(text);
  if (!raw) return { answer: text.trim(), matches: [] };
  const answer = typeof raw.answer === "string" ? raw.answer.trim() : "";
  const picks = Array.isArray(raw.tabs) ? raw.tabs : [];
  const seen = new Set<number>();
  const matches: TabEntry[] = [];
  for (const pick of picks) {
    const n = typeof pick === "string" ? Number(pick) : pick;
    if (!Number.isInteger(n) || n < 1 || n > entries.length || seen.has(n as number)) continue;
    seen.add(n as number);
    matches.push(entries[(n as number) - 1]);
    if (matches.length === ASK_MAX_MATCHES) break;
  }
  return { answer, matches };
}
