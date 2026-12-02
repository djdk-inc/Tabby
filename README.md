<p align="center"><img src="docs/logo.png" alt="Tabby, a tabby cat peeking out of a browser tab" width="160"></p>

<h1 align="center">Tabby</h1>

<p align="center">A calm, local-first Chrome extension: it groups your tabs by site, limits distracting sites during focus hours, and saves and restores whole sessions.</p>

## Install

macOS or Linux, in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/djdk-inc/tabby/main/install.sh | sh
```

Then, once:

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder the installer printed (`~/Tabby` by default; on macOS the path is already on your clipboard, so press `⌘⇧G` then `⌘V` in the dialog).
4. Optional: pin Tabby from Chrome's puzzle-piece Extensions menu.

**Updating** is the same command. Tabby reloads itself into the new version within a minute, or as soon as you open its popup, and keeps all your sessions and settings. Keep using the same folder, because Chrome ties Tabby's saved data to it.

To restore incognito windows, turn on **Allow in Incognito** on Tabby's details page in `chrome://extensions`. On Windows, download `tabby-X.Y.Z.zip` from the [latest release](https://github.com/djdk-inc/tabby/releases/latest), unzip it, and load that folder.

## What it does

- **Organize** (popup button or `⌘⇧X`): merges your windows, removes duplicate tabs, groups and sorts tabs by site, and collapses groups you haven't used in a while.
- **Groups tabs automatically** into native Chrome groups by site, alphabetically, with compact symbols for familiar sites (𝕏, ▶, 👽…).
- **Collapses the group you leave** and expands the one you enter. `⌃⇧→` / `⌃⇧←` steps through every tab, including tabs inside collapsed groups.
- **Focus tab limits** (off by default; turn on in Settings): during focus hours, at most 3 tabs each on the sites you list (YouTube, Reddit, X, Instagram and TikTok to start). A fourth tab closes as soon as it opens. You choose the hours, days and sites.
- **Sessions** (`⌘⇧S`): save every window and restore all of them or a single window, each in its original regular or incognito mode. The **Saved** tab lists every URL you've saved, once each, and both lists export to CSV.
- **Duplicates**: Organize removes duplicate tabs; automatic removal whenever a tab navigates is off by default (turn on in Settings).
- **Never closes** pinned tabs or tabs playing audio. Everything stays on your computer.

The complete feature list, with every default and rule, is in [PRODUCT.md](PRODUCT.md).

## Keyboard shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Organize | `⌘⇧X` | `Ctrl+Shift+X` |
| Save session | `⌘⇧S` | `Ctrl+Shift+S` |
| Next / previous tab | `⌃⇧→` / `⌃⇧←` | `Alt+Shift+→` / `Alt+Shift+←` |

If Chrome leaves one unassigned because of a conflict, set it at `chrome://extensions/shortcuts`.

## Develop

TypeScript throughout, built and tested with [Bun](https://bun.sh).

```sh
bun install
bunx playwright install chromium
bun run test          # everything below, in order
```

| Command | What it checks |
|---|---|
| `bun run check` | Repo rules: TypeScript only, the version lives only in `package.json` |
| `bun run typecheck` | Strict TypeScript over the extension, tests, evals and scripts |
| `bun run test:unit` | Unit tests, seeded property tests over thousands of random inputs, and the installer run against local ZIPs |
| `bun run evals` | Scores Tabby's grouping, duplicate, focus and schedule decisions on a realistic corpus; fails on any regression against `evals/baseline.json` |
| `bun run test:e2e` | Builds `dist/` and runs the real extension in headless Chromium with real `chrome.*` APIs and no network |
| `bun run test:release` | Packages the release ZIP, unzips it, and runs the browser suite against exactly what ships |

`bun run build` writes the loadable extension to `dist/`. Set `TABBY_HEADED=1` to watch the browser tests (this also runs the audible-tab test), and `TABBY_CHROMIUM_PATH` to use a specific Chromium or Chrome for Testing binary. CI runs the whole gate on every pull request, and nightly on Linux and macOS with three repeats to catch flaky tests.

Project conventions for people and agents are in [AGENTS.md](AGENTS.md).
