# Observed behavior of the source extensions

Observed 2026-10-28 in isolated, headed Playwright Chromium profiles (`tests/scripts/originals-observation.ts`). CRX3 packages came from Google's update service. Tabby does not ship them.

## Tab Organizer: Productivity Tool

- ID `hjdhimdmbhgadalmpkkfnpjeppnkfabd`, MV3, version 0.0.51.
- Permissions: `tabs`, `tabGroups`, `storage`, `alarms`, `sidePanel`.
- Grouped `example.com` tabs into a native group titled **Example**.
- Commands: group, save for later, close duplicates, sort tabs by domain or title, expand/collapse/ungroup groups, sort group titles.
- Site lists: domain or page-title grouping, search, window views, merging, duplicate review.

## Session Buddy

- ID `edacconmaakjimmfgnblocblbcdcpbko`, MV3, version 4.1.2.
- Its page listed the three open tabs.
- **Save** made a timestamped collection of three links and showed **Tabs saved**.
- UI had Collections, History, and Open from text.
- Store listing: session recovery, collections, search, import/export, local storage by default.

## Window Merger

- ID `fijodggmkbkjcmlpkpahjpepngppdppb`, MV3, version 1.5.0. Requested ID `fijodggmkbkjcmlpkpahjpepngpddppb` not found.
- Code defines a toolbar action and `Alt+Shift+M`. It merges normal and incognito windows separately and keeps pinned tabs, groups, collapse state, and mute state.
- The shortcut did not fire under Playwright. Its merge is unverified.
- Tabby's own merge passed in a real browser.
