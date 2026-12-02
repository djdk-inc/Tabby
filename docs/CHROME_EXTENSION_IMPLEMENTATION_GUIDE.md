# Implementing Chrome Extensions Reliably

Chrome API limits and quirks that Tabby works around.

Behavior: `PRODUCT.md`. Build, test, and release: `AGENTS.md`.

## Service worker

MV3 workers stop and restart at any time. Memory does not survive.

- Keep user data in `chrome.storage.local`.
- Keep per-browser-session state in `chrome.storage.session`.
- Rebuild derived state when the worker starts.
- Use `chrome.alarms` for periodic work, not timers.
- Register listeners when the module loads.

In-memory queues and short timers may order work. Correctness must not depend on them.

## Tab groups

- Group chips can't show images or favicons.
- `tabGroups.update()` sets only title, color, and collapsed state.
- So site icons are Unicode symbols in the title.
- A group's identity is its domain, not its title. Title changes must not break grouping, deduplication, or saved data.

## Tab activation

`tabs.onActivated` events can overlap. Queue them per window. Otherwise a stale event collapses the group the user just entered.

On a group switch:

1. Expand the new group first.
2. Record it as active.
3. Collapse the old group after a short wait.
4. Skip the collapse if the user came back or one of its tabs is active.

## Commands

Declare commands in `manifest.json`. Handle them in `chrome.commands.onCommand`.

- On macOS, `Command` means the Command key.
- `MacCtrl` means the Control key.
- Give each command an explicit `mac` key.

## Testing

- Unit tests can't cover `chrome.tabs`, `chrome.tabGroups`, or `chrome.windows`. Each behavior needs a real-browser test.
- Branded Google Chrome ignores `--load-extension`. Use Chromium or Chrome for Testing.
- `tab.audible` needs real audio playback. Don't fake the property.

## Packaging

**Load unpacked** takes the folder that holds `manifest.json`. Put that folder at the top of the install ZIP. Don't nest it deeper.

## Other extensions

Don't copy source code or UI from other extensions. Don't redistribute their packages. What was learned from them: `OBSERVED_BEHAVIOR.md`.

## Official references

- [Chrome Extensions documentation](https://developer.chrome.com/docs/extensions/)
- [Commands API](https://developer.chrome.com/docs/extensions/reference/api/commands)
- [Respond to commands](https://developer.chrome.com/docs/extensions/develop/ui/respond-to-commands)
- [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)
- [Tab Groups API](https://developer.chrome.com/docs/extensions/reference/api/tabGroups)
