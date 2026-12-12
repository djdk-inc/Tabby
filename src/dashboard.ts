import { DEFAULTS, normalizeFocusDomains, normalizeFocusLimit, savedUrls, type SavedFilter, type SavedWindow, type Session, type Settings } from "./core";
import { reportPageErrors } from "./errors";
import { savedToCsv, sessionsToCsv } from "./export";
import type { Response } from "./messages";
import { reloadIfWorkerStale } from "./self-update";
reportPageErrors("dashboard");
reloadIfWorkerStale();

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const all = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelectorAll<T>(s);

function showTab(name: string): void {
  if (!document.querySelector(`[data-tab="${name}"]`)) return;
  all("[data-tab],.panel").forEach((e) => e.classList.remove("active"));
  $(`[data-tab="${name}"]`).classList.add("active"); $(`#${name}`).classList.add("active");
}
all("[data-tab]").forEach((b) => b.onclick = () => { showTab(b.dataset.tab!); history.replaceState(null, "", `#${b.dataset.tab}`); });
showTab(location.hash.slice(1));

async function act(type: string, extra: object = {}): Promise<Response> {
  const r = await chrome.runtime.sendMessage({ type, ...extra }) as Response;
  if (!r.ok) throw new Error(r.error);
  await render();
  return r;
}
async function stored(): Promise<{ sessions: Session[]; cfg: Settings }> {
  const data = await chrome.storage.local.get(["sessions", "settings"]) as { sessions?: Session[]; settings?: Partial<Settings> };
  return { sessions: data.sessions || [], cfg: { ...DEFAULTS, ...(data.settings || {}) } };
}

$("#clearSessions").onclick = async () => {
  const { sessions } = await stored();
  if (!sessions.length || !confirm(`Delete all ${plural(sessions.length, "session")}? This can't be undone.`)) return;
  act("clear-sessions").catch(showSessionError);
};
$("#clearSaved").onclick = async () => {
  const { sessions, cfg } = await stored();
  const urls = savedUrls(sessions, savedFilter, cfg.stripTracking).map((e) => e.url);
  const count = urls.length;
  const scope = savedFilter === "all" ? "saved" : `${savedFilter} saved`;
  if (!count || !confirm(`Remove ${plural(count, "URL")} (${scope}) from every session? This can't be undone.`)) return;
  act("clear-saved", { filter: savedFilter, urls }).catch(showSessionError);
};
$("#saveSession").onclick = () => { act("save-session").catch(showSessionError); };
$("#exportSessionsCsv").onclick = async () => {
  const { sessions } = await stored();
  if (sessions.length) downloadCsv(sessionsToCsv(sessions), "tabby-sessions");
};
$("#exportSavedCsv").onclick = async () => {
  const { sessions, cfg } = await stored();
  const saved = savedUrls(sessions, savedFilter, cfg.stripTracking);
  if (saved.length) downloadCsv(savedToCsv(saved), savedFilter === "all" ? "tabby-saved" : `tabby-saved-${savedFilter}`);
};
let savedFilter: SavedFilter = "all";
all("[data-saved-filter]").forEach((b) => b.onclick = () => {
  savedFilter = b.dataset.savedFilter as SavedFilter;
  all("[data-saved-filter]").forEach((x) => x.classList.toggle("active", x === b));
  render();
});

async function render(): Promise<void> {
  const { sessions, cfg } = await stored();
  const saved = savedUrls(sessions, savedFilter, cfg.stripTracking);
  ($("#clearSaved") as HTMLButtonElement).disabled = !saved.length;
  ($("#clearSessions") as HTMLButtonElement).disabled = !sessions.length;
  $("#savedCount").textContent = `${saved.length} URL${saved.length === 1 ? "" : "s"}`;
  $("#savedList").innerHTML = saved.length ? saved.map((e) => `<li><a href="${esc(e.url)}" data-session-url data-incognito="${e.incognito && !e.regular}" title="${esc(e.title)}">${esc(e.url)}</a>${e.incognito ? `<span class="badge">Incognito</span>` : ""}</li>`).join("") : `<li class="muted">No saved URLs${savedFilter === "all" ? "" : ` from ${savedFilter} windows`}.</li>`;
  const openKeys = new Set([...all<HTMLDetailsElement>("#sessionList details[open]")].map((d) => d.dataset.key));
  $("#sessionList").innerHTML = sessions.length ? sessions.map(sessionHtml).join("") : `<div class="card muted">No sessions yet.</div>`;
  all<HTMLDetailsElement>("#sessionList details").forEach((d) => { d.open = openKeys.has(d.dataset.key); });
  const onButton = (sel: string, fn: (d: DOMStringMap) => Promise<unknown>) => all(sel).forEach((b) => b.onclick = (e) => {
    e.preventDefault(); e.stopPropagation(); $("#sessionStatus").textContent = ""; fn(b.dataset).catch(showSessionError);
  });
  onButton("[data-restore]", (d) => act("restore-session", { id: d.restore }));
  onButton("[data-restore-window]", (d) => act("restore-window", { id: d.restoreWindow, index: Number(d.index) }));
  onButton("[data-del-session]", (d) => act("delete-session", { id: d.delSession }));
  all<HTMLAnchorElement>("[data-session-url]").forEach((a) => a.onclick = (e) => {
    e.preventDefault();
    const url = a.getAttribute("href")!;
    (a.dataset.incognito === "true" ? chrome.windows.create({ url, incognito: true }) : chrome.tabs.create({ url })).catch(showSessionError);
  });
  all<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("[data-setting]").forEach((el) => {
    const value = cfg[el.dataset.setting as keyof Settings];
    if (el instanceof HTMLInputElement && el.type === "checkbox") el.checked = Boolean(value);
    else el.value = Array.isArray(value) ? value.join("\n") : String(value);
  });
  all<HTMLInputElement>("[data-focus-day]").forEach((el) => { el.checked = cfg.focusDays.includes(Number(el.dataset.focusDay)); });
}
function plural(n: number, word: string): string { return `${n} ${word}${n === 1 ? "" : "s"}`; }
function showSessionError(err: unknown): void { $("#sessionStatus").textContent = err instanceof Error ? err.message : String(err); }
function windowHtml(sessionId: string, w: SavedWindow, i: number): string {
  const urls = w.tabs.map((t) => `<li><a href="${esc(t.url)}" data-session-url data-incognito="${Boolean(w.incognito)}" title="${esc(t.title || t.url)}">${esc(t.url)}</a></li>`).join("");
  return `<details class="window" data-key="${esc(sessionId)}:${i}"><summary><span class="caret"></span><span>Window ${i + 1}</span>${w.incognito ? `<span class="badge">Incognito</span>` : ""}<span class="muted">${plural(w.tabs.length, "tab")}</span><span class="spacer"></span><button class="small" data-restore-window="${esc(sessionId)}" data-index="${i}">Open</button></summary><ul class="url-list">${urls}</ul></details>`;
}
function sessionHtml(x: Session): string {
  const date = new Date(x.createdAt).toLocaleString();
  const tabCount = x.windows.reduce((n, w) => n + w.tabs.length, 0);
  const meta = [plural(x.windows.length, "window"), plural(tabCount, "tab"), x.name.includes(date) ? "" : date].filter(Boolean).join(" · ");
  return `<details class="card session" data-key="${esc(x.id)}"><summary><span class="caret"></span><strong>${esc(x.name)}</strong><span class="muted">${meta}</span><span class="spacer"></span><button class="small" data-restore="${esc(x.id)}">Restore</button><button class="small danger" data-del-session="${esc(x.id)}">Remove</button></summary>${x.windows.map((w, i) => windowHtml(x.id, w, i)).join("")}</details>`;
}
function downloadFile(text: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type })); const link = document.createElement("a");
  link.href = url; link.download = filename; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function downloadCsv(text: string, name: string): void {
  downloadFile(text, `${name}-${new Date().toISOString().slice(0, 10)}.csv`, "text/csv");
}
$("#saveErrorLog").onclick = async () => {
  const { errorLog = [] } = await chrome.storage.local.get("errorLog") as { errorLog?: unknown[] };
  const version = chrome.runtime.getManifest().version;
  downloadFile(JSON.stringify({ extension: "Tabby", version, savedAt: new Date().toISOString(), errors: errorLog }, null, 2), "tabby_errors.json", "application/json");
  $("#errorLogStatus").textContent = `Saved tabby_errors.json: ${errorLog.length} error${errorLog.length === 1 ? "" : "s"}.`;
};
async function saveSetting<K extends keyof Settings>(key: K, value: Settings[K]): Promise<void> {
  const data = await chrome.storage.local.get("settings") as { settings?: Partial<Settings> };
  await chrome.storage.local.set({ settings: { ...(data.settings || {}), [key]: value } });
  $("#settingsStatus").textContent = "Saved.";
}
all<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("[data-setting]").forEach((el) => el.onchange = async () => {
  const key = el.dataset.setting as keyof Settings;
  let value: Settings[keyof Settings] = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked
    : el instanceof HTMLInputElement && el.type === "number" ? validNumber(el, key) : el.value;
  if (key === "focusDomains") value = normalizeFocusDomains(value);
  if (key === "focusLimit") { value = normalizeFocusLimit(value); (el as HTMLInputElement).value = String(value); }
  await saveSetting(key, value);
  if (key === "focusDomains" && Array.isArray(value)) el.value = value.join("\n");
});
all<HTMLInputElement>("[data-focus-day]").forEach((el) => el.onchange = async () => {
  const days = [...all<HTMLInputElement>("[data-focus-day]:checked")].map((day) => Number(day.dataset.focusDay));
  await saveSetting("focusDays", days);
});
function validNumber(el: HTMLInputElement, key: keyof Settings): number {
  const n = Number(el.value); const min = el.min === "" ? -Infinity : Number(el.min); const max = el.max === "" ? Infinity : Number(el.max);
  if (el.value === "" || !Number.isFinite(n)) return Number(DEFAULTS[key]);
  return Math.min(max, Math.max(min, n));
}
function esc(s = ""): string { return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!); }
render();
