// Dashboard side of tab reading: the Tabs panel (one row per page, duplicates folded) and the on/off switch in Settings.
import { DEFAULTS } from "../../extension/core.js";
import type { ReadingState } from "./worker.ts";
import type { TabEntry } from "./core.ts";
import { downloadNano } from "./nano.ts";
import { mountAsk } from "./ask.ts";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const ALL_PAGES = { origins: ["<all_urls>"] };

async function send<T>(type: string, extra: Record<string, unknown> = {}): Promise<T> {
  const response = await chrome.runtime.sendMessage({ type, ...extra });
  if (!response.ok) throw new Error(response.error);
  return response as T;
}

async function saveSetting(key: string, value: unknown): Promise<void> {
  const { settings } = await chrome.storage.local.get("settings");
  await chrome.storage.local.set({ settings: { ...DEFAULTS, ...(settings || {}), [key]: value } });
}

function esc(text = ""): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function host(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

function rowHtml(entry: TabEntry): string {
  const d = entry.digest;
  const detail = !d ? `<span class="muted">Not read yet</span>`
    : d.unreadable ? `<span class="muted">Claude can't read this page</span>`
    : esc(d.gist || "");
  const badges = [d?.kind && d.kind !== "other" ? `<span class="badge">${esc(d.kind)}</span>` : "",
    entry.tabIds.length > 1 ? `<span class="badge" title="Open in ${entry.tabIds.length} tabs">×${entry.tabIds.length}</span>` : ""].join("");
  return `<li class="tab-entry" data-key="${esc(entry.key)}"><div class="tab-entry-head"><a href="${esc(entry.url)}" data-focus-tab="${entry.tabIds[0]}" title="${esc(entry.url)}">${esc(entry.title)}</a>${badges}<span class="spacer"></span><span class="muted">${esc(host(entry.url))}</span></div><div class="tab-gist">${detail}</div></li>`;
}

function statusText(state: ReadingState): string {
  if (!state.enabled || !state.pageAccess) return "Tab reading is off. Turn it on in Settings to get a summary of each open page.";
  if (state.needsKey) return "Add your Anthropic API key in Settings to read tabs with Claude.";
  if (state.error) return state.error;
  const unread = state.entries.filter((e) => !e.digest).length;
  const who = state.reader === "claude" ? "Claude" : "Gemini Nano";
  return unread ? `${who} reads a few new pages in the background each minute. ${unread} not read yet.` : `${who} has read every open page.`;
}

// The whole Tabs feature (list, reading, settings) stays hidden until the user turns it on.
function showFeature(on: boolean): void {
  document.querySelectorAll<HTMLElement>('[data-feature="tabs"]').forEach((el) => { el.hidden = !on; });
  $<HTMLInputElement>("#tabFeaturesEnabled").checked = on;
  if (!on && $("#tabs").classList.contains("active")) $<HTMLButtonElement>('[data-tab="sessions"]').click();
}

async function renderTabs(): Promise<void> {
  const state = await send<ReadingState>("tab-reading-state");
  showFeature(state.featureEnabled);
  $("#tabCount").textContent = `${state.entries.length} page${state.entries.length === 1 ? "" : "s"} · ${state.tabCount} tab${state.tabCount === 1 ? "" : "s"}`;
  $("#tabReadingStatus").textContent = statusText(state);
  $("#tabReadingStatus").classList.toggle("error", Boolean(state.error));
  $<HTMLButtonElement>("#readNow").disabled = !(state.enabled && state.pageAccess && !state.needsKey);
  $("#tabEntries").innerHTML = state.entries.length ? state.entries.map(rowHtml).join("") : `<li class="muted">No open web pages.</li>`;
  document.querySelectorAll<HTMLAnchorElement>("[data-focus-tab]").forEach((a) => a.onclick = (event) => {
    event.preventDefault();
    send("focus-tab", { tabId: Number(a.dataset.focusTab) }).catch(() => {});
  });
  $<HTMLInputElement>("#tabReadingEnabled").checked = state.enabled && state.pageAccess;
}

async function turnReadingOff(): Promise<void> {
  await saveSetting("tabReadingEnabled", false);
  await send("forget-read-pages");
  await chrome.permissions.remove(ALL_PAGES).catch(() => false);
}

$<HTMLInputElement>("#tabFeaturesEnabled").onchange = async (event) => {
  const on = (event.target as HTMLInputElement).checked;
  if (!on) await turnReadingOff(); // hiding the feature also stops reading and deletes what was read
  await saveSetting("tabFeaturesEnabled", on);
  $("#settingsStatus").textContent = on ? "Saved. The Tabs list is on." : "Saved. The Tabs list is off and tab reading was stopped.";
  await renderTabs();
};

// Reading needs access to every page's text, asked for only when the user turns it on.
$<HTMLInputElement>("#tabReadingEnabled").onchange = async (event) => {
  const box = event.target as HTMLInputElement;
  const status = $("#settingsStatus");
  if (box.checked) {
    const granted = await chrome.permissions.request(ALL_PAGES).catch(() => false);
    if (!granted) { box.checked = false; status.textContent = "Tab reading needs permission to read pages."; return; }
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

// Gemini Nano downloads only after a user gesture, so turning reading on (a click) starts it when it is needed.
async function startNanoDownload(): Promise<void> {
  const { settings } = await chrome.storage.local.get("settings");
  if ({ ...DEFAULTS, ...(settings || {}) }.pageReader !== "nano" || typeof LanguageModel === "undefined") return;
  const availability = await LanguageModel.availability().catch(() => "unavailable");
  if (availability !== "downloadable" && availability !== "downloading") return;
  const status = $("#settingsStatus");
  downloadNano((fraction) => { status.textContent = `Downloading Gemini Nano… ${Math.round(fraction * 100)}%`; })
    .then(() => { status.textContent = "Gemini Nano is ready. Your open tabs will be read in the background."; send("read-tabs-now").catch(() => {}); })
    .catch((error) => { status.textContent = `Gemini Nano could not download: ${error.message}`; });
}

$<HTMLButtonElement>("#readNow").onclick = async () => {
  $("#tabReadingStatus").textContent = "Reading…";
  await send("read-tabs-now", { pass: "now" }).catch(() => {});
  await renderTabs();
};

// Pages fill in as the background reader finishes them, and the list follows tabs opening and closing.
let pending: ReturnType<typeof setTimeout> | undefined;
const later = () => { clearTimeout(pending); pending = setTimeout(() => renderTabs().catch(() => {}), 150); };
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ("tabDigest" in changes || "tabReadingError" in changes || "settings" in changes)) later();
});
chrome.tabs.onUpdated.addListener((_id, change) => { if (change.title || change.url) later(); });
chrome.tabs.onRemoved.addListener(later);
chrome.tabs.onActivated.addListener(later);
mountAsk($("#tabAsk"));
renderTabs();
