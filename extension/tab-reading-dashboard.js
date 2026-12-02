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

// src/tab-reading/ask.ts
function esc(text = "") {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function mountAsk(root, { closeOnPick = false } = {}) {
  root.innerHTML = `<form class="ask"><input type="search" name="question" maxlength="500" autocomplete="off" placeholder="Ask about your open tabs…" aria-label="Ask about your open tabs"></form>
<div class="ask-result" aria-live="polite"><p class="ask-answer"></p><ul class="ask-matches"></ul><p class="muted ask-note"></p></div>`;
  const form = root.querySelector("form");
  const input = form.querySelector("input");
  const answer = root.querySelector(".ask-answer");
  const list = root.querySelector(".ask-matches");
  const note = root.querySelector(".ask-note");
  let asked = 0;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question)
      return;
    const ticket = ++asked;
    answer.classList.remove("error");
    answer.textContent = "Thinking…";
    list.innerHTML = "";
    note.textContent = "";
    const response = await chrome.runtime.sendMessage({ type: "ask-tabs", question }).catch((error) => ({ ok: false, error: error.message }));
    if (ticket !== asked)
      return;
    if (!response.ok || response.error) {
      answer.classList.add("error");
      answer.textContent = response.error || "Could not answer.";
      return;
    }
    const result = response;
    answer.textContent = result.answer || "";
    list.innerHTML = result.matches.map((m) => `<li><a href="${esc(m.url)}" data-focus-tab="${m.tabId}" title="${esc(m.url)}">${esc(m.title)}</a>${m.tabs > 1 ? `<span class="badge">×${m.tabs}</span>` : ""}${m.gist ? `<div class="muted">${esc(m.gist)}</div>` : ""}</li>`).join("");
    list.querySelectorAll("[data-focus-tab]").forEach((a) => a.onclick = async (e) => {
      e.preventDefault();
      await chrome.runtime.sendMessage({ type: "focus-tab", tabId: Number(a.dataset.focusTab) }).catch(() => {});
      if (closeOnPick)
        window.close();
    });
    const who = result.model === "claude" ? "Claude" : "Gemini Nano";
    note.textContent = !result.total ? "" : result.considered < result.total ? `${who} looked at the ${result.considered} most recently viewed of your ${result.total} pages.${result.model === "nano" ? " Choose Claude in Settings to search all of them." : ""}` : `Answered by ${who} from ${result.total} open page${result.total === 1 ? "" : "s"}.`;
  };
}

// src/tab-reading/dashboard.ts
var $ = (selector) => document.querySelector(selector);
var ALL_PAGES = { origins: ["<all_urls>"] };
async function send(type, extra = {}) {
  const response = await chrome.runtime.sendMessage({ type, ...extra });
  if (!response.ok)
    throw new Error(response.error);
  return response;
}
async function saveSetting(key, value) {
  const { settings } = await chrome.storage.local.get("settings");
  await chrome.storage.local.set({ settings: { ...DEFAULTS, ...settings || {}, [key]: value } });
}
function esc2(text = "") {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
function rowHtml(entry) {
  const d = entry.digest;
  const detail = !d ? `<span class="muted">Not read yet</span>` : d.unreadable ? `<span class="muted">Claude can't read this page</span>` : esc2(d.gist || "");
  const badges = [
    d?.kind && d.kind !== "other" ? `<span class="badge">${esc2(d.kind)}</span>` : "",
    entry.tabIds.length > 1 ? `<span class="badge" title="Open in ${entry.tabIds.length} tabs">×${entry.tabIds.length}</span>` : ""
  ].join("");
  return `<li class="tab-entry" data-key="${esc2(entry.key)}"><div class="tab-entry-head"><a href="${esc2(entry.url)}" data-focus-tab="${entry.tabIds[0]}" title="${esc2(entry.url)}">${esc2(entry.title)}</a>${badges}<span class="spacer"></span><span class="muted">${esc2(host(entry.url))}</span></div><div class="tab-gist">${detail}</div></li>`;
}
function statusText(state) {
  if (!state.enabled || !state.pageAccess)
    return "Tab reading is off. Turn it on in Settings to get a summary of each open page.";
  if (state.needsKey)
    return "Add your Anthropic API key in Settings to read tabs with Claude.";
  if (state.error)
    return state.error;
  const unread = state.entries.filter((e) => !e.digest).length;
  const who = state.reader === "claude" ? "Claude" : "Gemini Nano";
  return unread ? `${who} reads a few new pages in the background each minute. ${unread} not read yet.` : `${who} has read every open page.`;
}
function showFeature(on) {
  document.querySelectorAll('[data-feature="tabs"]').forEach((el) => {
    el.hidden = !on;
  });
  $("#tabFeaturesEnabled").checked = on;
  if (!on && $("#tabs").classList.contains("active"))
    $('[data-tab="sessions"]').click();
}
async function renderTabs() {
  const state = await send("tab-reading-state");
  showFeature(state.featureEnabled);
  $("#tabCount").textContent = `${state.entries.length} page${state.entries.length === 1 ? "" : "s"} · ${state.tabCount} tab${state.tabCount === 1 ? "" : "s"}`;
  $("#tabReadingStatus").textContent = statusText(state);
  $("#tabReadingStatus").classList.toggle("error", Boolean(state.error));
  $("#readNow").disabled = !(state.enabled && state.pageAccess && !state.needsKey);
  $("#tabEntries").innerHTML = state.entries.length ? state.entries.map(rowHtml).join("") : `<li class="muted">No open web pages.</li>`;
  document.querySelectorAll("[data-focus-tab]").forEach((a) => a.onclick = (event) => {
    event.preventDefault();
    send("focus-tab", { tabId: Number(a.dataset.focusTab) }).catch(() => {});
  });
  $("#tabReadingEnabled").checked = state.enabled && state.pageAccess;
}
async function turnReadingOff() {
  await saveSetting("tabReadingEnabled", false);
  await send("forget-read-pages");
  await chrome.permissions.remove(ALL_PAGES).catch(() => false);
}
$("#tabFeaturesEnabled").onchange = async (event) => {
  const on = event.target.checked;
  if (!on)
    await turnReadingOff();
  await saveSetting("tabFeaturesEnabled", on);
  $("#settingsStatus").textContent = on ? "Saved. The Tabs list is on." : "Saved. The Tabs list is off and tab reading was stopped.";
  await renderTabs();
};
$("#tabReadingEnabled").onchange = async (event) => {
  const box = event.target;
  const status = $("#settingsStatus");
  if (box.checked) {
    const granted = await chrome.permissions.request(ALL_PAGES).catch(() => false);
    if (!granted) {
      box.checked = false;
      status.textContent = "Tab reading needs permission to read pages.";
      return;
    }
    await saveSetting("tabReadingEnabled", true);
    status.textContent = "Saved. Your open tabs will be read in the background.";
    await startNanoDownload();
    send("read-tabs-now").catch(() => {});
  } else {
    await turnReadingOff();
    status.textContent = "Saved. Tab reading is off and what Claude read was deleted.";
  }
  await renderTabs();
};
async function startNanoDownload() {
  const { settings } = await chrome.storage.local.get("settings");
  if ({ ...DEFAULTS, ...settings || {} }.pageReader !== "nano" || typeof LanguageModel === "undefined")
    return;
  const availability = await LanguageModel.availability().catch(() => "unavailable");
  if (availability !== "downloadable" && availability !== "downloading")
    return;
  const status = $("#settingsStatus");
  downloadNano((fraction) => {
    status.textContent = `Downloading Gemini Nano… ${Math.round(fraction * 100)}%`;
  }).then(() => {
    status.textContent = "Gemini Nano is ready. Your open tabs will be read in the background.";
    send("read-tabs-now").catch(() => {});
  }).catch((error) => {
    status.textContent = `Gemini Nano could not download: ${error.message}`;
  });
}
$("#readNow").onclick = async () => {
  $("#tabReadingStatus").textContent = "Reading…";
  await send("read-tabs-now", { pass: "now" }).catch(() => {});
  await renderTabs();
};
var pending;
var later = () => {
  clearTimeout(pending);
  pending = setTimeout(() => renderTabs().catch(() => {}), 150);
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (("tabDigest" in changes) || ("tabReadingError" in changes) || ("settings" in changes)))
    later();
});
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (change.title || change.url)
    later();
});
chrome.tabs.onRemoved.addListener(later);
chrome.tabs.onActivated.addListener(later);
mountAsk($("#tabAsk"));
renderTabs();
