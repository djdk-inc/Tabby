// Built from src/tab-reading by npm run build. Edit the TypeScript source, not this file.

// extension/core.js
var DEFAULTS = {
  autoOrganize: true,
  groupingMode: "domain",
  useSiteIcons: true,
  collapseInactive: true,
  collapseOnLeave: true,
  inactiveMinutes: 30,
  dedupeOnNavigate: true,
  protectPinned: true,
  protectAudible: true,
  stripTracking: true,
  focusLimitEnabled: true,
  focusStart: "00:00",
  focusEnd: "00:00",
  focusDays: [0, 1, 2, 3, 4, 5, 6],
  focusDomains: ["youtube.com", "reddit.com", "x.com", "instagram.com", "tiktok.com"],
  tabFeaturesEnabled: false,
  tabReadingEnabled: false,
  pageReader: "nano",
  askModel: "nano",
  anthropicApiKey: "",
  claudeModel: "claude-haiku-5-5",
  claudeEndpoint: "https://api.anthropic.com/v1/messages"
};
var MULTIPART_SUFFIXES = new Set(["co.uk", "org.uk", "com.au", "co.jp", "co.nz", "com.br"]);
var TRACKING = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid)$/i;
var SITE_ICONS = new Map([
  ["x.com", "\uD835\uDD4F"],
  ["twitter.com", "\uD835\uDD4F"],
  ["youtube.com", "▶"],
  ["reddit.com", "\uD83D\uDC7D"],
  ["wikipedia.org", "W"],
  ["spotify.com", "♫"],
  ["slack.com", "✣"],
  ["discord.com", "◉"],
  ["instagram.com", "◎"],
  ["tiktok.com", "♪"],
  ["linkedin.com", "in"],
  ["facebook.com", "f"]
]);
function isWebUrl(url = "") {
  return /^https?:\/\//i.test(url);
}
function canonicalUrl(raw, stripTracking = true) {
  if (!isWebUrl(raw))
    return raw;
  const url = new URL(raw);
  url.hash = "";
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  if (stripTracking) {
    [...url.searchParams.keys()].forEach((key) => TRACKING.test(key) && url.searchParams.delete(key));
    url.searchParams.sort();
  }
  if (url.pathname.length > 1)
    url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

// src/tab-reading/core.ts
var PAGE_KINDS = ["article", "news", "docs", "code", "video", "shopping", "social", "search", "app", "other"];
var DIGEST_LIMIT = 500;
var DIGEST_SYSTEM = `You read one web page and describe it for a person who will later look for it from a vague memory.
Reply with JSON only: {"gist": "<one sentence, at most 25 words, saying what the page is about>", "kind": "<one of: ${PAGE_KINDS.join(", ")}>", "topics": ["<2 to 5 short topic words>"]}`;
var DIGEST_SCHEMA = {
  type: "object",
  properties: {
    gist: { type: "string" },
    kind: { type: "string", enum: [...PAGE_KINDS] },
    topics: { type: "array", items: { type: "string" }, maxItems: 5 }
  },
  required: ["gist", "kind", "topics"]
};
var READ_LIMITS = {
  nano: { tick: 4, now: 10 },
  claude: { tick: 8, now: 50 }
};

class ReaderError extends Error {
  transient;
  pageOnly;
  constructor(message, transient = false, pageOnly = false) {
    super(message);
    this.transient = transient;
    this.pageOnly = pageOnly;
  }
}
function digestRequest({ url, title, description, text }) {
  return [`URL: ${url}`, `Title: ${title}`, description ? `Description: ${description}` : "", `Text:
${text || "(no readable text)"}`].filter(Boolean).join(`
`);
}
function firstJsonObject(text = "") {
  const start = text.indexOf("{");
  if (start < 0)
    return null;
  for (let end = text.lastIndexOf("}");end > start; end = text.lastIndexOf("}", end - 1)) {
    try {
      const value = JSON.parse(text.slice(start, end + 1));
      if (value && typeof value === "object" && !Array.isArray(value))
        return value;
    } catch {}
  }
  return null;
}
function parseDigestReply(text) {
  const raw = firstJsonObject(text) || {};
  const gist = typeof raw.gist === "string" ? raw.gist.trim().slice(0, 300) : "";
  if (!gist)
    return null;
  const kind = PAGE_KINDS.includes(raw.kind) ? raw.kind : "other";
  const topics = Array.isArray(raw.topics) ? raw.topics.filter((t) => typeof t === "string" && t.trim() !== "").map((t) => t.trim().slice(0, 40)).slice(0, 5) : [];
  return { gist, kind, topics };
}
function tabList(tabs, digest = {}, stripTracking = true) {
  const byUrl = new Map;
  for (const tab of tabs) {
    if (tab.id === undefined || !tab.url || !isWebUrl(tab.url) || tab.incognito)
      continue;
    const key = canonicalUrl(tab.url, stripTracking);
    const entry = byUrl.get(key) || { key, url: tab.url, title: tab.title || tab.url, tabIds: [], lastAccessed: -1, digest: digest[key] || null };
    const seen = tab.lastAccessed || 0;
    if (seen > entry.lastAccessed) {
      entry.tabIds.unshift(tab.id);
      Object.assign(entry, { lastAccessed: seen, url: tab.url, title: tab.title || tab.url });
    } else
      entry.tabIds.push(tab.id);
    byUrl.set(key, entry);
  }
  return [...byUrl.values()].sort((a, b) => b.lastAccessed - a.lastAccessed);
}
function pruneDigest(digest, openKeys, limit = DIGEST_LIMIT) {
  const open = new Set(openKeys);
  const ranked = Object.entries(digest).sort(([ka, a], [kb, b]) => Number(open.has(kb)) - Number(open.has(ka)) || b.readAt - a.readAt);
  return Object.fromEntries(ranked.slice(0, Math.max(limit, [...open].filter((k) => (k in digest)).length)));
}
var ASK_MAX_MATCHES = 5;
var ASK_SYSTEM = `You help a person find and understand their open browser tabs. You get a numbered list of their open pages (title, site, kind, a one-line summary when one exists, and when they last looked at it) and a question that is often vague, like "that article about the news thing". Answer only from the list. Point to the pages that match, best first; if nothing fits, say so and point to none.
Reply with JSON only: {"answer": "<one to three short sentences>", "tabs": [<numbers of the matching pages, best first, at most ${ASK_MAX_MATCHES}>]}`;
var ASK_SCHEMA = {
  type: "object",
  properties: {
    answer: { type: "string" },
    tabs: { type: "array", items: { type: "integer" }, maxItems: ASK_MAX_MATCHES }
  },
  required: ["answer", "tabs"]
};
function timeAgo(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1)
    return "just now";
  if (minutes < 60)
    return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}
function catalogLines(entries, now) {
  return entries.map((entry, i) => {
    const d = entry.digest;
    let site = entry.url;
    try {
      site = new URL(entry.url).hostname.replace(/^www\./, "");
    } catch {}
    const parts = [`[${i + 1}] ${entry.title}`, site];
    if (d?.kind && d.kind !== "other")
      parts.push(d.kind);
    if (d?.gist)
      parts.push(d.topics.length ? `${d.gist} (${d.topics.join(", ")})` : d.gist);
    if (entry.lastAccessed > 0)
      parts.push(`viewed ${timeAgo(now - entry.lastAccessed)}`);
    if (entry.tabIds.length > 1)
      parts.push(`open in ${entry.tabIds.length} tabs`);
    return parts.join(" — ");
  });
}
function askPrompt(lines, question) {
  return `Open pages:
${lines.join(`
`)}

Question: ${question}`;
}
function parseAskReply(text, entries) {
  const raw = firstJsonObject(text);
  if (!raw)
    return { answer: text.trim(), matches: [] };
  const answer = typeof raw.answer === "string" ? raw.answer.trim() : "";
  const picks = Array.isArray(raw.tabs) ? raw.tabs : [];
  const seen = new Set;
  const matches = [];
  for (const pick of picks) {
    const n = typeof pick === "string" ? Number(pick) : pick;
    if (!Number.isInteger(n) || n < 1 || n > entries.length || seen.has(n))
      continue;
    seen.add(n);
    matches.push(entries[n - 1]);
    if (matches.length === ASK_MAX_MATCHES)
      break;
  }
  return { answer, matches };
}

// src/tab-reading/claude.ts
async function askClaude(cfg, system, user, maxTokens = 300) {
  if (!cfg.anthropicApiKey)
    throw new ReaderError("Add your Anthropic API key in Settings.");
  let response;
  try {
    response = await fetch(cfg.claudeEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": cfg.anthropicApiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true"
      },
      body: JSON.stringify({ model: cfg.claudeModel, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] })
    });
  } catch (error) {
    throw new ReaderError(`Could not reach Anthropic: ${error.message}`, true);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 || response.status === 403)
      throw new ReaderError("Anthropic rejected the API key.");
    const transient = response.status === 408 || response.status === 429 || response.status >= 500;
    throw new ReaderError(`Anthropic returned ${response.status}: ${body.error?.message || response.statusText}`, transient);
  }
  return (body.content || []).filter((part) => part.type === "text").map((part) => part.text || "").join("");
}

// src/tab-reading/nano.ts
var OFFSCREEN_TARGET = "tab-reading-offscreen";
var OPTIONS = {
  expectedInputs: [{ type: "text", languages: ["en"] }],
  expectedOutputs: [{ type: "text", languages: ["en"] }]
};
var base = null;
function baseSession() {
  base ||= LanguageModel.create({ ...OPTIONS, initialPrompts: [{ role: "system", content: DIGEST_SYSTEM }] }).catch((error) => {
    base = null;
    throw error;
  });
  return base;
}
async function nanoUnavailableReason() {
  if (typeof LanguageModel === "undefined")
    return { ok: false, error: "Gemini Nano isn't available in this version of Chrome. Choose Claude under Tab reading in Settings." };
  const availability = await LanguageModel.availability(OPTIONS);
  if (availability === "unavailable")
    return { ok: false, error: "Gemini Nano isn't available on this computer. Choose Claude under Tab reading in Settings." };
  if (availability === "downloadable")
    return { ok: false, error: "Gemini Nano isn't downloaded yet. Turn tab reading off and on in Settings to download it." };
  if (availability === "downloading")
    return { ok: false, error: "Gemini Nano is downloading. Reading starts when it's ready.", transient: true };
  return null;
}
async function readPage(request) {
  const unavailable = await nanoUnavailableReason();
  if (unavailable)
    return unavailable;
  const session = await (await baseSession()).clone();
  try {
    return { ok: true, reply: await session.prompt(request, { responseConstraint: DIGEST_SCHEMA }) };
  } catch (error) {
    return { ok: false, error: `Gemini Nano could not read this page: ${error.message}`, pageOnly: true };
  } finally {
    session.destroy();
  }
}
async function askNano(lines, question) {
  const unavailable = await nanoUnavailableReason();
  if (unavailable)
    return unavailable;
  const session = await LanguageModel.create({ ...OPTIONS, initialPrompts: [{ role: "system", content: ASK_SYSTEM }] });
  try {
    const room = session.contextWindow - session.contextUsage - 300;
    const fits = async (k) => await session.measureContextUsage(askPrompt(lines.slice(0, k), question), { responseConstraint: ASK_SCHEMA }) <= room;
    let k = lines.length;
    if (!await fits(k)) {
      let low = 0, high = k;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (await fits(mid))
          low = mid;
        else
          high = mid - 1;
      }
      k = low;
    }
    if (k === 0 && lines.length)
      return { ok: false, error: "The question is too long for Gemini Nano." };
    return { ok: true, considered: k, reply: await session.prompt(askPrompt(lines.slice(0, k), question), { responseConstraint: ASK_SCHEMA }) };
  } finally {
    session.destroy();
  }
}
async function downloadNano(onProgress) {
  const session = await LanguageModel.create({
    ...OPTIONS,
    monitor: (m) => m.addEventListener("downloadprogress", (event) => onProgress(event.loaded))
  });
  session.destroy();
}

// src/tab-reading/worker.ts
var ALL_PAGES = { origins: ["<all_urls>"] };
var TEXT_LIMIT = 6000;
var reading = null;
var creatingOffscreen = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument())
    return;
  creatingOffscreen ||= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.DOM_PARSER],
    justification: "Runs Chrome's on-device Gemini Nano model to summarize open pages."
  }).finally(() => {
    creatingOffscreen = null;
  });
  await creatingOffscreen;
}
async function summarize(cfg, request) {
  if (cfg.pageReader === "claude")
    return askClaude(cfg, DIGEST_SYSTEM, request);
  await ensureOffscreen();
  const reply = await chrome.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "read", request });
  if (!reply?.ok)
    throw new ReaderError(reply?.error || "Gemini Nano did not answer.", reply?.transient ?? true, reply?.pageOnly ?? false);
  return reply.reply || "";
}
function needsKey(cfg) {
  return cfg.pageReader === "claude" && !cfg.anthropicApiKey;
}
function hasPageAccess() {
  return chrome.permissions.contains(ALL_PAGES);
}
function extractPage(limit) {
  const meta = document.querySelector('meta[name="description"], meta[property="og:description"]');
  const root = document.querySelector("article, main, [role=main]") || document.body;
  return { title: document.title, description: meta?.content?.trim() || "", text: (root?.innerText || "").replace(/\s+/g, " ").trim().slice(0, limit) };
}
async function readDigest() {
  return (await chrome.storage.local.get("tabDigest")).tabDigest || {};
}
async function setError(error) {
  await chrome.storage.local.set({ tabReadingError: error });
}
function readOpenTabs(cfg, pass = "tick") {
  const limit = (READ_LIMITS[cfg.pageReader] || READ_LIMITS.nano)[pass];
  reading ||= readUnread(cfg, limit).finally(() => {
    reading = null;
  });
  return reading;
}
async function readUnread(cfg, limit) {
  if (!cfg.tabFeaturesEnabled || !cfg.tabReadingEnabled || needsKey(cfg) || !await hasPageAccess())
    return { read: 0 };
  const tabs = await chrome.tabs.query({});
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  const digest = await readDigest();
  const entries = tabList(tabs, digest, cfg.stripTracking);
  const openKeys = entries.map((entry) => entry.key);
  let read = 0;
  for (const entry of entries.filter((e) => !e.digest)) {
    if (read >= limit)
      break;
    const tabId = entry.tabIds.find((id) => byId.get(id)?.status === "complete" && !byId.get(id)?.discarded);
    if (tabId === undefined)
      continue;
    let page;
    try {
      [{ result: page }] = await chrome.scripting.executeScript({ target: { tabId }, func: extractPage, args: [TEXT_LIMIT] });
    } catch {}
    let next;
    if (!page) {
      next = { title: entry.title, readAt: Date.now(), gist: null, kind: null, topics: [], unreadable: true };
    } else {
      let reply = "";
      try {
        reply = await summarize(cfg, digestRequest({ url: entry.url, ...page, title: page.title || entry.title }));
      } catch (error) {
        if (!(error instanceof ReaderError))
          throw error;
        if (!error.pageOnly) {
          await setError(error.message);
          break;
        }
      }
      const parsed = parseDigestReply(reply);
      next = parsed ? { title: page.title || entry.title, readAt: Date.now(), ...parsed } : { title: page.title || entry.title, readAt: Date.now(), gist: null, kind: null, topics: [], unreadable: true };
    }
    digest[entry.key] = next;
    await chrome.storage.local.set({ tabDigest: pruneDigest(digest, openKeys) });
    await setError(null);
    read += 1;
  }
  return { read };
}
async function readingState(cfg) {
  const [tabs, digest, pageAccess, stored] = await Promise.all([
    chrome.tabs.query({}),
    readDigest(),
    hasPageAccess(),
    chrome.storage.local.get("tabReadingError")
  ]);
  const entries = tabList(tabs, digest, cfg.stripTracking);
  return {
    featureEnabled: cfg.tabFeaturesEnabled,
    enabled: cfg.tabFeaturesEnabled && cfg.tabReadingEnabled,
    pageAccess,
    reader: cfg.pageReader,
    needsKey: needsKey(cfg),
    error: stored.tabReadingError || null,
    entries,
    tabCount: entries.reduce((n, e) => n + e.tabIds.length, 0)
  };
}
async function forgetReadPages() {
  await chrome.storage.local.remove(["tabDigest", "tabReadingError"]);
}
async function focusTab(tabId) {
  try {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId !== undefined)
      await chrome.windows.update(tab.windowId, { focused: true });
    return { focused: tabId };
  } catch {
    return { focused: null };
  }
}
var CLAUDE_ASK_PAGES = 400;
async function askTabs(cfg, question) {
  const model = cfg.askModel === "claude" ? "claude" : "nano";
  const q = question.trim().slice(0, 500);
  const [tabs, digest] = await Promise.all([chrome.tabs.query({}), readDigest()]);
  const entries = tabList(tabs, digest, cfg.stripTracking);
  const result = { answer: null, error: null, matches: [], considered: 0, total: entries.length, model };
  if (!cfg.tabFeaturesEnabled)
    return { ...result, error: "Turn on the Tabs list in Settings to ask about your tabs." };
  if (!q)
    return { ...result, error: "Type a question about your open tabs." };
  if (!entries.length)
    return { ...result, answer: "You have no open web pages." };
  const lines = catalogLines(entries, Date.now());
  let reply = "";
  try {
    if (model === "claude") {
      result.considered = Math.min(lines.length, CLAUDE_ASK_PAGES);
      reply = await askClaude(cfg, ASK_SYSTEM, askPrompt(lines.slice(0, result.considered), q), 600);
    } else {
      await ensureOffscreen();
      const nano = await chrome.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: "ask", lines, question: q });
      if (!nano?.ok)
        throw new ReaderError(nano?.error || "Gemini Nano did not answer.");
      result.considered = nano.considered ?? 0;
      reply = nano.reply || "";
    }
  } catch (error) {
    if (!(error instanceof ReaderError))
      throw error;
    return { ...result, error: error.message };
  }
  const { answer, matches } = parseAskReply(reply, entries.slice(0, result.considered));
  return {
    ...result,
    answer: answer || (matches.length ? "These look like a match:" : "Nothing in your open tabs matches that."),
    matches: matches.map((m) => ({ tabId: m.tabIds[0], title: m.title, url: m.url, gist: m.digest?.gist || null, tabs: m.tabIds.length }))
  };
}
export {
  askTabs,
  focusTab,
  forgetReadPages,
  hasPageAccess,
  readOpenTabs,
  readingState
};
