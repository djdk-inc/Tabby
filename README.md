<p align="center"><img src="docs/logo.png" alt="Tabby, a tabby cat peeking out of a browser tab" width="160"></p>

<h1 align="center">Tabby</h1>

<p align="center">A local-first Chrome extension that groups tabs by site, limits distracting sites during focus hours, and saves sessions.</p>

## Install

macOS or Linux, in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/djdk-inc/tabby/main/install.sh | sh
```

Then, once:

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick the folder the installer printed (`~/Tabby` by default). On macOS, press `⌘⇧G`, then `⌘V` to paste it.
4. Optional: pin Tabby from the Extensions menu.

- **Update**: run the same command. Keep the same folder; Chrome ties your data to it.
- **Incognito**: turn on **Allow in Incognito** in Tabby's details.
- **Windows**: unzip `tabby-X.Y.Z.zip` from the [latest release](https://github.com/djdk-inc/tabby/releases/latest) and load that folder.

## What it does

- **Organize**: merges windows, removes duplicates, groups tabs by site, and collapses idle groups.
- Collapses the group you leave; expands the one you enter.
- **Focus limits** (off by default): at most 3 tabs per distracting site during hours you set.
- **Sessions**: save every window; restore all or one. Export to CSV.
- Never closes pinned or audible tabs. Nothing leaves your computer.

## Keyboard shortcuts

| Action | macOS | Windows / Linux |
|---|---|---|
| Organize | `⌘⇧X` | `Ctrl+Shift+X` |
| Save session | `⌘⇧S` | `Ctrl+Shift+S` |
| Next / previous tab | `⌃⇧→` / `⌃⇧←` | `Alt+Shift+→` / `Alt+Shift+←` |

Fix a missing shortcut at `chrome://extensions/shortcuts`.

## More

- [PRODUCT.md](PRODUCT.md): every feature, default and rule.
- [AGENTS.md](AGENTS.md): building, testing and releasing.
- License: MIT — see [LICENSE](LICENSE). Take it and do whatever you want with it.
