# Tabby: product features

Every user-visible behavior of Tabby, collated from the README and the code (`src/`). Each line is
something a user can observe; the area it lives in is noted so a change can be traced to its tests.
When behavior changes, this file changes in the same PR.

Tabby is a local-first Manifest V3 Chrome extension. It keeps the tab strip organized, limits
distracting sites during focus hours, and saves and restores sessions. Nothing leaves the machine.

---

## 1. Organize (one action)

The **Organize** button in the popup, or `⌘⇧X` / `Ctrl+Shift+X`, runs four steps on the current window, in order:

1. **Merge windows** (see §6)
2. **Remove duplicate tabs** (see §3)
3. **Group and sort** (see §2)
4. **Collapse inactive groups** (see §4)

The popup then reports what happened: *"Merged N windows, removed N duplicates, organized N tabs, and collapsed N groups."* If something goes wrong it shows *"Could not complete: …"*.

## 2. Grouping

- **Native Chrome tab groups**, one per site. Only `http://` and `https://` tabs are grouped. Chrome pages, extension pages, `file:` and `about:` tabs are left alone.
- **Domain mode** (default): subdomains fold into their site (`mail.google.com` → `google.com`). These two-part suffixes are recognized: `co.uk`, `org.uk`, `com.au`, `co.jp`, `co.nz`, `com.br` (`news.bbc.co.uk` → `bbc.co.uk`).
- **Subdomain mode**: each full host is its own group.
- `www.` and letter case are ignored; ports do not split a group. `localhost`, IPv4 and IPv6 addresses are their own groups.
- **Site symbols** (on by default): recognized sites use a compact title instead of the domain. These are 𝕏 (x.com, twitter.com), ▶ (YouTube), 👽 (Reddit), W (Wikipedia), ♫ (Spotify), ✣ (Slack), ◉ (Discord), ◎ (Instagram), ♪ (TikTok), *in* (LinkedIn) and *f* (Facebook). Other sites fall back to the domain.
- **Order**: pinned tabs first, then groups in alphabetical order, then ungrouped tabs. A strip that is already in order is never reshuffled.
- **Colors** cycle through Chrome's nine group colors in alphabetical order.
- An existing group with the same title is reused, so tabs from merged windows join one group.
- **Automatic** (on by default): a tab is grouped when it navigates or finishes loading, and a new tab about 0.6 s after it opens.
- Pinned and audible tabs are never moved into groups while protection is on (§3).

## 3. Duplicates and protection

- Two tabs are duplicates when their URLs match after Tabby ignores:
  - the `#fragment`
  - `www.` and the letter case of the host
  - a trailing `/` on a path
  - the order of query parameters
  - tracking parameters (`utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`), unless **Ignore tracking parameters** is off
- Duplicates are removed within the window being organized. **Remove duplicates on navigation** also removes them whenever a tab navigates. It is **off by default** since 2.8.0 (flag `dedupeOnNavigate`).
- **Which tab survives**: a protected tab first, then the active tab, then the most recently used tab, then the oldest.
- **Protection** (both on by default): pinned tabs and tabs currently playing audio are never closed as duplicates and never regrouped.

## 4. Collapsing groups

- **Collapse on leave** (on by default): switching to a tab in another group collapses the group you left (after about 0.3 s) and expands the one you entered. This also applies when the active tab is dragged into a group.
- **Collapse inactive groups** (on by default): a group collapses once none of its tabs is active and none has been used for **30 minutes** (1–10,080, configurable). This is checked every minute and on Organize.

## 5. Tab stepping

- `⌃⇧→` / `⌃⇧←` on macOS (`Alt+Shift+→` / `Alt+Shift+←` on Windows/Linux) moves to the next or previous tab in strip order. Unlike Chrome's `Ctrl+Tab`, it includes tabs inside collapsed groups, and it wraps at both ends.
- Entering a collapsed group expands it; leaving collapses it again (§4).

## 6. Merging windows

- **Like with like**: regular windows merge into the current window, and incognito windows merge into one incognito window. Chrome cannot move tabs between the two.
- Pinned tabs stay pinned (and keep mute state); other tabs keep their order.
- After a merge, same-site groups from different windows become one group.
- Organizing a background window keeps its tabs in that window.

## 7. Focus tab limits

- During focus hours, at most **3 tabs per limited domain**, counted across all regular windows. A fourth tab on that domain **closes as soon as it opens**.
- **Off by default** (since 2.7.0, flag `focusLimitEnabled` in `src/flags.ts`). Turn it on in Settings. When on, the default schedule is all day, every day, for `youtube.com`, `reddit.com`, `x.com`, `instagram.com`, `tiktok.com`.
- **Existing installs**: a user who has ever saved a setting has their on/off choice stored and keeps it. A user who never opened Settings follows the new default, so the limit turns off.
- **Schedule**: start and end time (local time) and weekdays.
  - Equal times mean all day.
  - Overnight ranges (e.g. 22:00–06:00) run into the next morning and belong to the starting day.
  - The start minute is included; the end minute is not.
- **Domains**: one per line. Pasted URLs, `www.` and capitals are cleaned up automatically, and subdomains count toward the parent (`old.reddit.com` counts as `reddit.com`). Look-alikes such as `notreddit.com` do not count.
- **What counts**: every tab on the domain, including pinned, audible, and still-loading tabs (counted by where they are going).
- **What triggers it**: only a tab *entering* the domain, meaning a new tab or an existing tab navigating there from elsewhere. Browsing within a tab already on the domain is never limited.
  - Turning on a schedule never closes tabs already open.
  - Several links opened at once (e.g. Cmd-click ×5) are checked one at a time, so only 3 stay.
  - The limit keeps working after Chrome restarts or Tabby reloads.
- The popup shows the current state: active, off, or on but outside hours (with the schedule).
- **Upgrade rule**: a schedule still at the pre-2.1 default (09:00–17:00 weekdays, never customized) moves to all day, every day. Its on/off switch is kept, and an untouched "off" follows the current default. A customized schedule is kept.

## 8. Sessions

- **Save**: the **Save current session** button, or `⌘⇧S` / `Ctrl+Shift+S` (the toolbar icon shows a green ✓ for 2 s).
  - A session records every regular and incognito window.
  - For each web tab it keeps the URL, title, pinned and muted state, and group name.
  - The default name is *Session \<date time\>*.
- **Browse**: sessions are compact rows (*N windows · N tabs · date*). A row expands into its windows and a window into its URLs. Expanded rows stay expanded while the list updates.
- **Restore**: either a whole session (the first window gets focus) or **Open** on a single window.
  - Each window reopens in the mode it was saved in, regular or incognito, with pinned and mute state, and is then grouped.
  - Restoring an incognito window needs **Allow in Incognito**; without it Tabby explains how to turn it on.
- **Open one URL**: clicking a URL opens it in a new tab, or in an incognito window if it was saved only from incognito.
- **Remove** deletes a session.

## 9. Saved URLs

- The **Saved** tab lists every URL from all sessions once (duplicates merged by the rules in §3), alphabetically, with a count.
- **Filters**:
  - **All**
  - **Incognito**: saved from any incognito window, shown with a badge
  - **Regular**: never saved from an incognito window
  The Incognito and Regular lists never overlap.

## 10. Export

- **Sessions → Export CSV**: `tabby-sessions-YYYY-MM-DD.csv`, one row per tab: session id, session name, created at, window index, tab index, title, url, pinned, muted, group.
- **Saved → Export CSV**: `tabby-saved[-filter]-YYYY-MM-DD.csv` for the current filter, with columns url, title, incognito, regular.
- Cells are quoted where needed. Cells starting with `=`, `+`, `-` or `@` are prefixed with `'` so spreadsheet apps don't run them as formulas.
- There is no JSON export.

## 11. Settings (all stored locally)

| Setting | Default |
|---|---|
| Enable focus tab limits | **off** |
| Active hours / days | 00:00–00:00 (all day), every day |
| Limited domains | youtube.com, reddit.com, x.com, instagram.com, tiktok.com |
| Organize existing and new tabs automatically | on |
| Group by | Domain |
| Use compact site icons when recognized | on |
| Collapse a group when I leave it | on |
| Collapse inactive groups | on |
| Inactive after (minutes) | 30 (1–10,080; an emptied or out-of-range value is corrected, never saved as 0) |
| Remove duplicates on navigation | **off** |
| Protect pinned tabs | on |
| Protect audible tabs | on |
| Ignore tracking parameters when deduplicating | on |

Every change saves immediately (*"Saved."*). Every on/off default here comes from its feature flag (§15).

## 12. Keyboard shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Organize | `⌘⇧X` | `Ctrl+Shift+X` |
| Save session | `⌘⇧S` | `Ctrl+Shift+S` |
| Next tab (incl. collapsed groups) | `⌃⇧→` | `Alt+Shift+→` |
| Previous tab | `⌃⇧←` | `Alt+Shift+←` |

Chrome can leave a suggested shortcut unassigned if it conflicts with another one; change it at `chrome://extensions/shortcuts`.

## 13. Error log

- Unexpected failures are kept in a local log and saved to `~/Downloads/tabby_errors.json`. This covers the service worker, background listeners, actions, and the popup and dashboard pages.
- Each entry has: message, source, stack, version, count, first seen, last seen.
- Repeats are counted, not duplicated, and the log holds at most 200 entries.
- Explained situations (e.g. "Allow Tabby in Incognito…") and tab-strip races Tabby recovers from are not errors.
- The log starts empty on each update (entries from other versions are also dropped whenever the worker starts). The file is dropped from Chrome's download list but stays on disk.

## 14. Install and updates

- **Install / update**: `curl -fsSL https://raw.githubusercontent.com/djdk-inc/tabby/main/install.sh | sh` (macOS, Linux).
  - On the first run, Chrome needs a one-time **Load unpacked** step. The folder path is copied to the clipboard on macOS.
  - Later runs update in place. Tabby notices the new version (at worker start, every minute, and whenever the popup or dashboard opens) and reloads itself.
  - If Chrome keeps running the old background code after an update and a restart, Tabby notices that too and reloads once. Each build knows its own version: the worker checks itself, and the popup and dashboard check the worker. A worker from before 2.6.3, which cannot report its version, is replaced as soon as the popup or dashboard opens.
  - Sessions and settings are kept, because the install folder never moves.
- The installer refuses a download that isn't Tabby or is corrupt, and never overwrites a folder holding another extension. An existing install in `~/Downloads/tabby-1.1.1` is updated where it is.
- Not on the Chrome Web Store. Chrome may warn about developer-mode extensions after a restart.

## 15. Feature flags

Every feature that can be switched on or off has one flag in `src/flags.ts`, and that flag is the feature's default for anyone who hasn't chosen in Settings. A user's own choice always wins and is stored. Saving a setting stores only that choice, so untouched settings keep following their flags when a release changes a default.

Everything else is derived from the registry: the settings defaults, build overrides (e.g. `TABBY_FLAGS="dedupeOnNavigate=true" bun run build`; an unknown flag or a non-boolean value fails the build), a browser test that a build with every flag flipped starts with every feature flipped, and this table. The compiler rejects an on/off setting that has no flag.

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
| `focusLimitEnabled` | **off** | Focus tab limits: at most 3 tabs per limited domain during focus hours |
<!-- flags-table:end -->

## 16. Privacy and permissions

- All settings, sessions, and the error log live in `chrome.storage.local`. Nothing is sent anywhere.
- Permissions:
  - `tabs` and `tabGroups`: organize
  - `storage`: settings and sessions
  - `alarms`: per-minute collapse and update check
  - `downloads`: only to write `tabby_errors.json`

## 17. Known gaps

Measured by `bun run evals` (see `evals/baseline.json`):

- **Grouping uses a short suffix list, not the full Public Suffix List.** Sites under unlisted shared suffixes are lumped into one group:
  - `abc.net.au` → `net.au`
  - every `*.ac.uk` university → `ac.uk`
  - `example.co.in` → `co.in`
  - every `*.github.io` page → `github.io`
  - every `*.vercel.app` → `vercel.app`
  Workaround: Subdomain mode.
- **Incognito** behavior cannot be tested automatically (automation cannot turn on *Allow in Incognito*), so it is checked by hand.
- **Self-reload into a new version** is checked by hand. In tests, Chrome unloads rather than reloads an extension that automation loaded, so the tests see the reload request, and the new code on the next start, but not the live reload.
- **Audible-tab protection** is only tested headed (`TABBY_HEADED=1`), because headless Chromium has no audio.
- **No Windows installer**: on Windows, unzip the release by hand.
