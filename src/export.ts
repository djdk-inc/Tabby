import type { SavedUrl, Session } from "./core";

export function sessionsToCsv(sessions: Session[]): string {
  const rows: unknown[][] = [["session_id", "session_name", "created_at", "window_index", "tab_index", "title", "url", "pinned", "muted", "group"]];
  for (const session of sessions) {
    session.windows.forEach((window, windowIndex) => {
      window.tabs.forEach((tab, tabIndex) => rows.push([
        session.id,
        session.name,
        new Date(session.createdAt).toISOString(),
        windowIndex + 1,
        tabIndex + 1,
        tab.title || "",
        tab.url,
        Boolean(tab.pinned),
        Boolean(tab.muted),
        tab.group || ""
      ]));
    });
  }
  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

// Saved URLs as CSV: one row per URL, with which kinds of window it was saved from.
export function savedToCsv(entries: SavedUrl[]): string {
  const rows: unknown[][] = [["url", "title", "incognito", "regular"], ...entries.map((e) => [e.url, e.title || "", e.incognito, e.regular])];
  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

// Spreadsheet apps run a cell starting with = + - @ (or tab/CR) as a formula; a saved page title
// is untrusted text, so such cells get a leading apostrophe.
function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
