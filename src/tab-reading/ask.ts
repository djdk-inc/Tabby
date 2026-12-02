// The "ask your tabs" box, shared by the popup and the dashboard's Tabs panel.
import type { AskResult } from "./worker.ts";

function esc(text = ""): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function mountAsk(root: HTMLElement, { closeOnPick = false } = {}): void {
  root.innerHTML = `<form class="ask"><input type="search" name="question" maxlength="500" autocomplete="off" placeholder="Ask about your open tabs…" aria-label="Ask about your open tabs"></form>
<div class="ask-result" aria-live="polite"><p class="ask-answer"></p><ul class="ask-matches"></ul><p class="muted ask-note"></p></div>`;
  const form = root.querySelector<HTMLFormElement>("form")!;
  const input = form.querySelector<HTMLInputElement>("input")!;
  const answer = root.querySelector<HTMLElement>(".ask-answer")!;
  const list = root.querySelector<HTMLElement>(".ask-matches")!;
  const note = root.querySelector<HTMLElement>(".ask-note")!;
  let asked = 0;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    const ticket = ++asked; // a newer question replaces an older answer still in flight
    answer.classList.remove("error"); answer.textContent = "Thinking…"; list.innerHTML = ""; note.textContent = "";
    const response = await chrome.runtime.sendMessage({ type: "ask-tabs", question }).catch((error) => ({ ok: false, error: error.message }));
    if (ticket !== asked) return;
    if (!response.ok || response.error) {
      answer.classList.add("error"); answer.textContent = response.error || "Could not answer.";
      return;
    }
    const result = response as AskResult;
    answer.textContent = result.answer || "";
    list.innerHTML = result.matches.map((m) => `<li><a href="${esc(m.url)}" data-focus-tab="${m.tabId}" title="${esc(m.url)}">${esc(m.title)}</a>${m.tabs > 1 ? `<span class="badge">×${m.tabs}</span>` : ""}${m.gist ? `<div class="muted">${esc(m.gist)}</div>` : ""}</li>`).join("");
    list.querySelectorAll<HTMLAnchorElement>("[data-focus-tab]").forEach((a) => a.onclick = async (e) => {
      e.preventDefault();
      await chrome.runtime.sendMessage({ type: "focus-tab", tabId: Number(a.dataset.focusTab) }).catch(() => {});
      if (closeOnPick) window.close();
    });
    const who = result.model === "claude" ? "Claude" : "Gemini Nano";
    note.textContent = !result.total ? ""
      : result.considered < result.total
      ? `${who} looked at the ${result.considered} most recently viewed of your ${result.total} pages.${result.model === "nano" ? " Choose Claude in Settings to search all of them." : ""}`
      : `Answered by ${who} from ${result.total} open page${result.total === 1 ? "" : "s"}.`;
  };
}
