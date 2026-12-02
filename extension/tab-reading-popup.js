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

// src/tab-reading/popup.ts
var { settings } = await chrome.storage.local.get("settings");
if ({ ...DEFAULTS, ...settings || {} }.tabFeaturesEnabled)
  mountAsk(document.querySelector("#ask"), { closeOnPick: true });
