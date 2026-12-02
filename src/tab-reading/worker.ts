// Service-worker side of tab reading: once a minute (and on "Read now"), the chosen model reads open pages
// that have no digest yet, one page at a time.
import { askClaude, type ClaudeSettings } from "./claude.ts";
import {
  ASK_SYSTEM, DIGEST_SYSTEM, READ_LIMITS, ReaderError, askPrompt, catalogLines, digestRequest, parseAskReply, parseDigestReply, pruneDigest, tabList,
  type Answerer, type Digest, type DigestStore, type PageReader, type PageText, type TabEntry
} from "./core.ts";
import { OFFSCREEN_TARGET, type NanoReply } from "./nano.ts";

export interface ReadingSettings extends ClaudeSettings { tabFeaturesEnabled: boolean; tabReadingEnabled: boolean; stripTracking: boolean; pageReader: PageReader; askModel: Answerer }
export interface AskMatch { tabId: number; title: string; url: string; gist: string | null; tabs: number }
export interface AskResult { answer: string | null; error: string | null; matches: AskMatch[]; considered: number; total: number; model: Answerer }
export interface ReadingState {
  featureEnabled: boolean; enabled: boolean; pageAccess: boolean; reader: PageReader; needsKey: boolean; error: string | null;
  entries: TabEntry[]; tabCount: number;
}

const ALL_PAGES = { origins: ["<all_urls>"] };
const TEXT_LIMIT = 6000;
let reading: Promise<{ read: number }> | null = null;
let creatingOffscreen: Promise<void> | null = null;

async function ensureOffscreen(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  creatingOffscreen ||= chrome.offscreen.createDocument({
    url: "offscreen.html", reasons: [chrome.offscreen.Reason.DOM_PARSER],
    justification: "Runs Chrome's on-device Gemini Nano model to summarize open pages."
  }).finally(() => { creatingOffscreen = null; });
  await creatingOffscreen;
}

async function summarize(cfg: ReadingSettings, request: string): Promise<string> {
  if (cfg.pageReader === "claude") return askClaude(cfg, DIGEST_SYSTEM, request);
  await ensureOffscreen();
  const reply = await chrome.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "read", request }) as NanoReply | undefined;
  if (!reply?.ok) throw new ReaderError(reply?.error || "Gemini Nano did not answer.", reply?.transient ?? true, reply?.pageOnly ?? false);
  return reply.reply || "";
}

function needsKey(cfg: ReadingSettings): boolean {
  return cfg.pageReader === "claude" && !cfg.anthropicApiKey;
}

export function hasPageAccess(): Promise<boolean> {
  return chrome.permissions.contains(ALL_PAGES);
}

// Runs in the page. Prefers the main content area, collapses whitespace, and caps the text sent to Claude.
function extractPage(limit: number): Omit<PageText, "url"> {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="description"], meta[property="og:description"]');
  const root = document.querySelector<HTMLElement>("article, main, [role=main]") || document.body;
  return { title: document.title, description: meta?.content?.trim() || "", text: (root?.innerText || "").replace(/\s+/g, " ").trim().slice(0, limit) };
}

async function readDigest(): Promise<DigestStore> {
  return ((await chrome.storage.local.get("tabDigest")).tabDigest as DigestStore | undefined) || {};
}

async function setError(error: string | null): Promise<void> {
  await chrome.storage.local.set({ tabReadingError: error });
}

// Single-flight: the minute tick and "Read now" never read the same page twice at once.
export function readOpenTabs(cfg: ReadingSettings, pass: "tick" | "now" = "tick"): Promise<{ read: number }> {
  const limit = (READ_LIMITS[cfg.pageReader] || READ_LIMITS.nano)[pass];
  reading ||= readUnread(cfg, limit).finally(() => { reading = null; });
  return reading;
}

async function readUnread(cfg: ReadingSettings, limit: number): Promise<{ read: number }> {
  if (!cfg.tabFeaturesEnabled || !cfg.tabReadingEnabled || needsKey(cfg) || !(await hasPageAccess())) return { read: 0 };
  const tabs = await chrome.tabs.query({});
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const digest = await readDigest();
  const entries = tabList(tabs, digest, cfg.stripTracking);
  const openKeys = entries.map((entry) => entry.key);
  let read = 0;
  for (const entry of entries.filter((e) => !e.digest)) {
    if (read >= limit) break;
    // A discarded or still-loading tab has no page to read yet; a later tick picks it up.
    const tabId = entry.tabIds.find((id) => byId.get(id)?.status === "complete" && !byId.get(id)?.discarded);
    if (tabId === undefined) continue;
    let page: Omit<PageText, "url"> | undefined;
    try {
      [{ result: page }] = await chrome.scripting.executeScript({ target: { tabId }, func: extractPage, args: [TEXT_LIMIT] });
    } catch {}
    let next: Digest;
    if (!page) {
      // Chrome forbids scripts on some pages (the Web Store, PDFs, error pages): remember that instead of retrying forever.
      next = { title: entry.title, readAt: Date.now(), gist: null, kind: null, topics: [], unreadable: true };
    } else {
      let reply = "";
      try {
        reply = await summarize(cfg, digestRequest({ url: entry.url, ...page, title: page.title || entry.title }));
      } catch (error) {
        if (!(error instanceof ReaderError)) throw error;
        if (!error.pageOnly) {
          await setError(error.message);
          break; // a bad key, a missing model, or an outage fails every page the same way; try again next pass
        }
      }
      const parsed = parseDigestReply(reply);
      next = parsed
        ? { title: page.title || entry.title, readAt: Date.now(), ...parsed }
        : { title: page.title || entry.title, readAt: Date.now(), gist: null, kind: null, topics: [], unreadable: true };
    }
    digest[entry.key] = next;
    await chrome.storage.local.set({ tabDigest: pruneDigest(digest, openKeys) }); // save each page so progress survives worker shutdown
    await setError(null);
    read += 1;
  }
  return { read };
}

export async function readingState(cfg: ReadingSettings): Promise<ReadingState> {
  const [tabs, digest, pageAccess, stored] = await Promise.all([
    chrome.tabs.query({}), readDigest(), hasPageAccess(), chrome.storage.local.get("tabReadingError")
  ]);
  const entries = tabList(tabs, digest, cfg.stripTracking);
  return {
    featureEnabled: cfg.tabFeaturesEnabled, enabled: cfg.tabFeaturesEnabled && cfg.tabReadingEnabled, pageAccess, reader: cfg.pageReader, needsKey: needsKey(cfg),
    error: (stored.tabReadingError as string | null | undefined) || null,
    entries, tabCount: entries.reduce((n, e) => n + e.tabIds.length, 0)
  };
}

// Turning reading off forgets everything Claude read.
export async function forgetReadPages(): Promise<void> {
  await chrome.storage.local.remove(["tabDigest", "tabReadingError"]);
}

export async function focusTab(tabId: number): Promise<{ focused: number | null }> {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
    return { focused: tabId };
  } catch {
    return { focused: null }; // the tab closed after the list was drawn
  }
}

// Claude sees at most this many pages per question (about 25k tokens); Gemini Nano sees as many as fit its context window.
const CLAUDE_ASK_PAGES = 400;

export async function askTabs(cfg: ReadingSettings, question: string): Promise<AskResult> {
  const model: Answerer = cfg.askModel === "claude" ? "claude" : "nano";
  const q = question.trim().slice(0, 500);
  const [tabs, digest] = await Promise.all([chrome.tabs.query({}), readDigest()]);
  const entries = tabList(tabs, digest, cfg.stripTracking);
  const result: AskResult = { answer: null, error: null, matches: [], considered: 0, total: entries.length, model };
  if (!cfg.tabFeaturesEnabled) return { ...result, error: "Turn on the Tabs list in Settings to ask about your tabs." };
  if (!q) return { ...result, error: "Type a question about your open tabs." };
  if (!entries.length) return { ...result, answer: "You have no open web pages." };
  const lines = catalogLines(entries, Date.now());
  let reply = "";
  try {
    if (model === "claude") {
      result.considered = Math.min(lines.length, CLAUDE_ASK_PAGES);
      reply = await askClaude(cfg, ASK_SYSTEM, askPrompt(lines.slice(0, result.considered), q), 600);
    } else {
      await ensureOffscreen();
      const nano = await chrome.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "ask", lines, question: q }) as NanoReply | undefined;
      if (!nano?.ok) throw new ReaderError(nano?.error || "Gemini Nano did not answer.");
      result.considered = nano.considered ?? 0;
      reply = nano.reply || "";
    }
  } catch (error) {
    if (!(error instanceof ReaderError)) throw error;
    return { ...result, error: error.message }; // explained to the user, not a bug
  }
  const { answer, matches } = parseAskReply(reply, entries.slice(0, result.considered));
  return {
    ...result, answer: answer || (matches.length ? "These look like a match:" : "Nothing in your open tabs matches that."),
    matches: matches.map((m) => ({ tabId: m.tabIds[0], title: m.title, url: m.url, gist: m.digest?.gist || null, tabs: m.tabIds.length }))
  };
}
