# Tabby

Tabby is a local-first Manifest V3 Chrome extension that consolidates the requested tab-organizing, window-merging, and session-saving workflows.

## Features

- Organizes existing and newly navigated web tabs into native Chrome groups by domain or full subdomain.
- Orders native groups alphabetically and gives them stable Chrome colors.
- Uses compact symbols for recognized sites (for example `𝕏` instead of `x.com`) and falls back to the domain name.
- Runs merge windows, URL deduplication, grouping/sorting, and inactive-group collapse together through **Organize**.
- Collapses groups after a configurable inactive period and reopens the active group.
- Collapses the group you leave immediately and expands the group you enter (default on).
- Steps to the next or previous tab with a shortcut, including tabs inside collapsed groups (Chrome's `Ctrl+Tab` skips those), wrapping at the ends.
- Removes duplicate URLs, optionally ignoring fragments and common tracking parameters.
- Never automatically closes or regroups a pinned or currently audible tab when protection is enabled.
- Saves and restores multi-window sessions, including pinned, muted, and incognito state; each window reopens in the mode it was saved in.
- **Saved** lists every URL from all sessions once (tracking parameters and fragments ignored), alphabetically, filterable by All, Incognito (saved from any incognito window), or Regular (never saved from one).
- Shows sessions as compact rows that expand into windows and their URLs; any single window can be reopened on its own.
- Exports sessions (Sessions tab) and saved URLs (Saved tab, current filter) as CSV.
- Consolidates windows like with like: regular windows merge into the current window and incognito windows merge into one incognito window (Chrome cannot move tabs between the two). Pinned tabs stay pinned.
- Coalesces same-domain groups from merged windows into one native group.
- Limits configured domains to 3 tabs across all normal Chrome windows during configurable local-time focus hours and weekdays: a fourth tab on the domain closes as soon as it opens. Every tab counts, pinned and audible ones included; browsing inside a tab already on the domain is never limited.
- Stores all settings and sessions locally in `chrome.storage.local`.
- Keeps a local log of unexpected errors and saves it to your downloads folder as `tabby_errors.json` (repeats are counted, not duplicated; the log resets on each update). Nothing is sent anywhere; the `downloads` permission exists only for this file.

## Install in Chrome

macOS or Linux, in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/djdk-inc/tabby/main/install.sh | sh
```

Then, once:

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder the installer printed (`~/Tabby` by default; on macOS the path is already on your clipboard, so press `⌘⇧G` then `⌘V` in the dialog).
4. Optional: pin **Tabby** from Chrome's Extensions menu.

**Updating** is the same command. It replaces the folder's contents, and Tabby reloads itself into the new version, keeping your sessions and settings. Keep using the same folder, because Chrome ties Tabby's saved data to it. An existing install in `~/Downloads/tabby-1.1.1` is updated where it is.

On Windows, download `tabby-X.Y.Z.zip` from the [latest release](https://github.com/djdk-inc/tabby/releases/latest), unzip it, and load that folder. Chrome may show a warning for developer-mode extensions after a restart; this build is not on the Chrome Web Store.

Keyboard shortcuts on macOS:

- `Command+Shift+X`: run the complete **Organize** workflow
- `Command+Shift+S`: save the current session (the Tabby icon shows a ✓)
- `Control+Shift+→` / `Control+Shift+←`: next / previous tab, including collapsed groups

Keyboard shortcuts on Windows/Linux:

- `Ctrl+Shift+X`: run the complete **Organize** workflow
- `Ctrl+Shift+S`: save the current session
- `Alt+Shift+Right` / `Alt+Shift+Left`: next / previous tab, including collapsed groups

Chrome can leave a suggested shortcut unassigned when it conflicts with the browser or another extension. Verify or change the active binding at `chrome://extensions/shortcuts`.

## Use

The toolbar popup has three buttons: **Organize** (merge windows, remove duplicates, group and sort, collapse inactive groups), **Sessions** (save, browse, and restore sessions), and **Settings**.

Focus tab limits are on by default, all day, every day, for the domains listed in Settings (YouTube, Reddit, X, Instagram, TikTok). Updating from an earlier version moves a schedule still at the old default (9–5 weekdays) to all day, every day, and turns limits on; a schedule you changed is kept. In Settings, choose local start and end times, active weekdays, and one limited domain per line. Equal start and end times mean all day on the selected days; overnight ranges continue into the next morning. Subdomains count under the configured parent domain. Limits apply only to a tab entering the domain while the schedule is active (a new tab, or an existing tab navigating there from elsewhere), so enabling a schedule never closes tabs already open.

Automatic grouping only handles `http://` and `https://` tabs. Chrome internal pages, extension pages, and protected pinned/audible tabs are deliberately left alone. Domain mode uses a compact built-in public-suffix heuristic; choose **Subdomain** when exact host boundaries matter.

## Test

Tabby is TypeScript, built and tested with [Bun](https://bun.sh). `bun run build` writes the loadable extension to `dist/`.

```sh
bun install
bunx playwright install chromium
bun run test        # repo rules, strict typecheck, unit + property tests, evals, browser tests
bun run evals       # score grouping, duplicate, focus and schedule decisions; fails on regressions
bun run test:release  # package the release ZIP, unzip it, run the browser suite against it
```

The browser suite (`bun run test:e2e`) builds `dist/` and launches an isolated Chromium profile with the real unpacked extension. It does not mock `chrome.tabs`, `chrome.tabGroups`, `chrome.windows`, or `chrome.storage`, and it needs no network: the real hosts it uses resolve to a local HTTPS server. It runs in Chromium's new headless mode (`channel: "chromium"`), which loads MV3 extensions without opening windows. Set `TABBY_HEADED=1` to watch it (this also runs the audible-tab test, because headless Chromium has no audio output), and `TABBY_CHROMIUM_PATH` to use a specific Chromium or Chrome for Testing binary. CI runs `bun run test` on every pull request, and nightly on Linux and macOS with the browser suite repeated 3× to catch flaky tests.

Restoring incognito windows requires **Allow in Incognito** on Tabby's details page at `chrome://extensions`.

Development, testing, and release conventions are in `AGENTS.md`.
