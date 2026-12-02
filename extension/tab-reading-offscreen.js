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

// src/tab-reading/offscreen.ts
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.target !== OFFSCREEN_TARGET)
    return;
  const work = message.type === "ask" ? askNano(message.lines, message.question) : readPage(message.request);
  work.then(sendResponse, (error) => sendResponse({ ok: false, error: `Gemini Nano failed: ${error.message}`, transient: true }));
  return true;
});
