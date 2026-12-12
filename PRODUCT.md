# Tabby: product features

Every user-visible behavior of Tabby, a local-first Manifest V3 Chrome extension. Update it in the same PR.

## 1. Organize

**Organize** (popup button or §12 shortcut) runs on the current window, in order: merge windows (§6), remove duplicates (§3), group and sort (§2), collapse inactive groups (§4).

The popup then shows *"Merged N windows, removed N duplicates, organized N tabs, and collapsed N groups."* or *"Could not complete: …"*.

## 2. Grouping

- One Chrome tab group per site, for `http://` and `https://` tabs only.
- **Group by** Domain (default) folds subdomains into the site: `mail.google.com` → `google.com`. Two-part suffixes: `co.uk`, `org.uk`, `com.au`, `co.jp`, `co.nz`, `com.br` (`news.bbc.co.uk` → `bbc.co.uk`).
- **Group by** Subdomain uses the full host.
- `www.`, case and ports are ignored. `localhost`, IPv4 and IPv6 addresses get their own groups.
- **Use compact site icons when recognized** titles groups 𝕏 (x.com, twitter.com), ▶ (YouTube), 👽 (Reddit), W (Wikipedia), ♫ (Spotify), ✣ (Slack), ◉ (Discord), ◎ (Instagram), ♪ (TikTok), *in* (LinkedIn), *f* (Facebook).
- Order: pinned tabs, groups A–Z by title, ungrouped tabs. A strip already in order is left alone.
- Colors cycle through Chrome's nine, in A–Z title order.
- A group with the same title is reused.
- **Organize existing and new tabs automatically** groups a tab when it navigates or loads, and a new tab after about 0.6 s.

## 3. Duplicates

Two URLs match ignoring the `#fragment`, `www.`, host case, a trailing `/` on the path, query order, and, with **Ignore tracking parameters when deduplicating**, `utm_*`, `fbclid`, `gclid`, `mc_cid` and `mc_eid`.

- Organize removes duplicates in its window. **Remove duplicates on navigation** also does so on every navigation.
- Kept tab: protected, else active, else most recently used, else oldest.
- **Protect pinned tabs** / **Protect audible tabs**: those tabs are never closed as duplicates or regrouped.

## 4. Collapsing groups

- **Collapse a group when I leave it**: switching groups, or dragging the active tab into a group, collapses the old group after about 0.3 s and expands the new one.
- **Collapse inactive groups**: a group collapses when no tab in it is active or was used within **Inactive after (minutes)**, checked every minute and on Organize.
- **Inactive after (minutes)**: 30, range 1–10,080. Empty or out-of-range input is corrected, never saved as 0.

## 5. Tab stepping

**Next tab** / **Previous tab** (§12) step through the strip, wrapping at both ends. Unlike `Ctrl+Tab`, they enter collapsed groups, expanding them on entry and collapsing them on exit.

## 6. Merging windows

- Regular windows merge into the current window, incognito windows into one incognito window.
- Pinned tabs keep pin and mute state; other tabs keep their order.
- Same-site groups merge.
- Organizing a background window keeps its tabs there.

## 7. Focus tab limits

**Enable focus tab limits**: during **Active hours / days**, each of the **Limited domains** allows **Tabs allowed per domain** tabs (1–50, default 3) across all regular windows. One more closes as it opens.

- Defaults: 3 tabs; all day, every day; youtube.com, reddit.com, x.com, instagram.com, tiktok.com.
- Hours are local. Equal start and end mean all day. An overnight range (22:00–06:00) belongs to its start day. The start minute counts; the end minute does not.
- One domain per line. Pasted URLs, `www.` and capitals are cleaned up. Subdomains count (`old.reddit.com` is `reddit.com`); look-alikes (`notreddit.com`) do not.
- Every tab on the domain counts, including pinned, audible and loading tabs (by destination).
- Only a tab entering the domain (new or navigating in) triggers it. Browsing within the domain and turning on a schedule close nothing.
- Links opened together (e.g. Cmd-click ×5) are checked one by one; 3 stay.
- Survives Chrome restarts and Tabby reloads.
- Popup states: active, off, or on but outside hours (with the schedule).
- Upgrade: once, a stored 09:00–17:00 Monday–Friday schedule (the pre-2.1 default) becomes all day, every day. Limits stay on only if the user turned them on.

## 8. Sessions

- **Save current session** (or §12 shortcut) saves every regular and incognito window. The toolbar icon shows a green ✓ for 2 s.
- Each web tab keeps URL, title, pinned, muted and group name. Default name: *Session \<date time\>*.
- A session row (*N windows · N tabs · date*) expands into windows, then URLs, and stays expanded when the list updates.
- Restore a whole session (first window focused) or one window (**Open**). Windows reopen regular or incognito as saved, with pin and mute state, then get grouped.
- Restoring incognito needs **Allow in Incognito**; otherwise Tabby explains how to turn it on.
- Clicking a URL opens a new tab, or an incognito window if saved only from incognito.
- **Remove** deletes a session.
- **Clear sessions** deletes every session after a confirmation. It is disabled when there are none.

## 9. Saved URLs

**Saved** lists each URL from all sessions once (matched per §3), A–Z, with a count. Filters: **All**; **Incognito** (saved from any incognito window, badged); **Regular** (never saved from incognito).

**Clear saved** removes the URLs listed under the current filter from every session after a confirmation. A window or session left with no tabs is removed; a URL shared by incognito and regular windows goes from both. It is disabled when the list is empty.

## 10. Export (CSV only)

- **Sessions → Export CSV**: `tabby-sessions-YYYY-MM-DD.csv`, one row per tab: session id, session name, created at, window index, tab index, title, url, pinned, muted, group.
- **Saved → Export CSV**: `tabby-saved[-filter]-YYYY-MM-DD.csv` for the current filter: url, title, incognito, regular.
- Cells are quoted as needed. Cells starting with `=`, `+`, `-` or `@` get a leading `'`.

## 11. Settings

Changes save locally at once (*"Saved."*).

## 12. Keyboard shortcuts

macOS / Windows and Linux:

- Organize: `⌘⇧X` / `Ctrl+Shift+X`
- Save session: `⌘⇧S` / `Ctrl+Shift+S`
- Next tab: `⌃⇧→` / `Alt+Shift+→`
- Previous tab: `⌃⇧←` / `Alt+Shift+←`

Chrome may leave a conflicting shortcut unassigned; set it at `chrome://extensions/shortcuts`.

## 13. Error log

- Unexpected failures (service worker, background listeners, actions, popup, dashboard) are logged in Tabby's storage.
- **Settings → Save error log** saves them as `tabby_errors.json`: version, time saved, and the entries.
- Fields: message, source, stack, version, count, first seen, last seen.
- Repeats raise the count. At most 200 entries.
- Not logged: explained situations (e.g. "Allow Tabby in Incognito…") and recovered tab-strip races.
- Each update empties the log. Each worker start drops other versions' entries.

## 14. Install and updates

- `curl -fsSL https://raw.githubusercontent.com/djdk-inc/tabby/main/install.sh | sh` installs or updates Tabby on macOS and Linux.
- First run: one **Load unpacked** in Chrome. On macOS the folder path is copied to the clipboard.
- Later runs update in place, keeping sessions and settings. Tabby notices (worker start, every minute, popup or dashboard open) and reloads itself.
- If Chrome keeps old background code after an update and restart, Tabby reloads once.
- A pre-2.6.3 worker is replaced when the popup or dashboard opens.
- The installer rejects corrupt or non-Tabby downloads and never overwrites another extension's folder.
- An install in `~/Downloads/tabby-1.1.1` is updated in place.
- Not on the Chrome Web Store. Chrome may warn about developer-mode extensions after a restart.

## 15. Feature flags

- Each on/off setting's default is one flag in `src/flags.ts`. The compiler rejects a setting without one.
- Only user-changed settings are stored; the rest follow the flags.
- `TABBY_FLAGS="dedupeOnNavigate=true" bun run build` overrides flags. An unknown flag or non-boolean value fails the build.
- A browser test flips every flag and expects every feature flipped.

<!-- flags-table:start (generated by bun run flags:docs) -->
| Flag | Default | Feature |
|---|---|---|
| `autoOrganize` | on | Group existing and newly opened tabs into site groups automatically |
| `useSiteIcons` | on | Compact symbols as group titles for recognized sites (𝕏, ▶, 👽…) |
| `collapseOnLeave` | on | Collapse the group you leave and expand the one you enter |
| `collapseInactive` | on | Collapse groups no tab has used for the inactive period |
| `dedupeOnNavigate` | **off** | Close duplicate tabs automatically whenever a tab navigates (Organize still removes duplicates) |
| `stripTracking` | on | Ignore tracking parameters (utm_*, fbclid, gclid…) when matching duplicates |
| `protectPinned` | on | Never close or regroup pinned tabs |
| `protectAudible` | on | Never close or regroup tabs playing audio |
| `focusLimitEnabled` | **off** | Focus tab limits: a capped number of tabs (default 3) per limited domain during focus hours |
<!-- flags-table:end -->

## 16. Privacy and permissions

Nothing leaves your computer.

Least privilege: Tabby asks only for what its features need. A feature that needs more asks when you turn it on, so a default install never grows.

- `tabs`, `tabGroups`: organize
- `storage`: settings, sessions and error log
- `alarms`: per-minute collapse and update check

## 17. Known gaps

From `bun run evals` (`evals/baseline.json`):

- Without the Public Suffix List, unlisted shared suffixes become one group: `abc.net.au` → `net.au`, `*.ac.uk`, `example.co.in` → `co.in`, `*.github.io`, `*.vercel.app`. Use Subdomain mode.
- Audible protection is tested only headed (`TABBY_HEADED=1`).
- No Windows installer: unzip the release by hand.

## 18. Roadmap

Not built yet.

### Tabby daemon

Tabby helps with tabs using Chrome's built-in Gemini Nano. It runs on your computer; nothing leaves it.

- **Search tabs by meaning.** "The tab about cats playing" finds it, open or saved.
- **Read tabs for you.** Summarize a tab, a group or a window.
- **Tidy by age and use.** Suggest closing or saving tabs you haven't used in a while (Chrome records each tab's last use). Group by topic, not only by site.
- **Needs a capable computer.** Desktop Chrome only, about 22 GB free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM and 4 cores. Chrome downloads the model on first use. Without it, these features stay off.
- **Asks only when turned on.** Reading page text needs permission to read sites. Tabby asks for it when you turn the daemon on, so a default install keeps today's permissions.
- **Runs in the background.** Chrome extensions have no always-running process, so the daemon works on tab events and timers.
