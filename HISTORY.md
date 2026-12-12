# History

Why Tabby's code is the way it is. The code has no comments; the reasons live here.

## Updates and self-reload

`src/self-update.ts`, `install.sh`

- Tabby is installed unpacked, so an update replaces the files in its folder. Two things can lag after that:
  - Chrome still runs the old version, because the manifest on disk is newer than the one running.
  - Chrome shows the new manifest but runs the old service worker. It caches the worker script in the profile, and keeps it after a folder update plus a browser restart.
- `chrome.runtime.reload()` fixes both. The build writes its version into the code (`TABBY_BUILD_VERSION`), so code can tell which version it is without trusting the manifest.
- A stale-code reload is tried once per version. If Chrome still serves old code after that, reloading again would loop and close the popup each time.
- Workers before 2.6.3 don't know the `build-version` message and answer `{ ok: false }`. Pages treat that answer as stale.
- A worker that doesn't answer at all is also treated as stale (2.9.0). An old cached worker can crash on start when the new manifest drops a permission it uses: 2.8.0's worker used `chrome.downloads`, which 2.9.0 removed. Without this, the popup waited forever after an update plus a restart. Found by `test:chrome`.
- Chrome doesn't fire `onInstalled` for every way an unpacked folder gets updated. Migrations and the error-log reset therefore also run on every worker start.
- `install.sh` copies every other file first and `manifest.json` last, renamed into place. Tabby reloads when the manifest changes, so it never sees a half-copied folder, and Chrome never reads a half-written manifest.
- `install.sh` is shell because people installing Tabby have no Bun or Node. It reads the latest tag from the `/releases/latest` redirect, so it needs no API token.
- `install.sh` copies the folder path to the clipboard only when `pbcopy` works. Under `set -e`, a failing `pbcopy` (over SSH, in a sandbox, with no pasteboard) used to end a first install with exit 1 before it printed the setup steps. Found by running the unit tests inside Claude Code's sandbox.
- `install.sh` options:
  - `TABBY_DIR`: the folder. Default: an existing `~/Downloads/tabby-1.1.1`, else `~/Tabby`. Keep the same folder, because Chrome ties Tabby's saved data to it.
  - `TABBY_VERSION`: install this version instead of the latest.
  - `TABBY_ZIP`: install a local ZIP (used by tests).
- An extension loaded with `--load-extension` is unloaded, not reloaded, when it calls `chrome.runtime.reload()`. So `tests/e2e` stops at the reload request. `tests/chrome` installs with `Extensions.loadUnpacked`, which reloads like a user's install.

## Error log

`src/service-worker.ts`, `src/errors.ts`

- The log lives in storage. **Save error log** downloads it from the dashboard, a click Chrome allows without the `downloads` permission.
- Until 2.9.0, every change was also copied to `~/Downloads/tabby_errors.json` with the `downloads` permission. That cost every user a "Manage your downloads" warning and raced in Chrome. Two writes started at once: one was cancelled and the other never finished (fixed in 2.6.3 with one writer). Even one writer was cancelled when Tabby reloaded itself mid-write (found by `test:chrome` in CI after 2.8.0). Users got nothing from the file, so 2.9.0 dropped it.
- Each new version starts a fresh log: fixed errors disappear and unfixed ones come back.
- Entries a pre-2.6.3 worker logs when a page asks its version are dropped. They carry the new version but aren't bugs.
- `UserFacingError` marks normal situations explained to the user, such as a missing permission. They are shown, not logged.
- Background listeners never throw uncaught errors. Failures go to the log.
- The build is unminified so stack traces in the log point at readable code.

## Tab strip

`src/service-worker.ts`

- Tabs and groups change while Tabby works: the user closes a tab, a duplicate is removed, a link opens into a group. Chrome errors from that mean "the strip moved". The step is skipped, and the next pass converges.
- `chrome.tabs.group` gets `createProperties.windowId`. Without it, Chrome creates the group in the focused window and moves the tabs there. Across profiles that throws "Tabs can only be moved between windows in the same profile".
- Sorting moves groups last to first, to just after the pinned tabs. That spot is always a group boundary, so no index is computed against a strip that may change.
- An already-sorted strip is left alone, so repeated passes never visibly reshuffle tabs.
- Activating a tab in a collapsed group expands that group; the activation listener collapses the group left behind. When the active tab joins a group (through Organize, or the user dragging it), that group becomes the one a later switch leaves.
- Tab stepping exists because Chrome's own tab switching skips tabs inside collapsed groups.
- Windows merge like with like, because Chrome can't move tabs between incognito and regular windows.
- A brief ✓ on the toolbar icon makes a keyboard save visible.

## Focus limits

`src/service-worker.ts`, `src/core.ts`

- Each tab's last limited domain is kept in session storage, which survives worker restarts. It tells a tab moving around inside a domain from one entering it.
- A tab the worker never saw open only has its first navigation recorded.
- A reload or browser restart empties session storage. Every open tab is recorded before any check runs, so a tab open before the reload still counts when it later enters a domain.
- Checks run one at a time in event order, so a burst of new tabs sees each earlier close.
- A tab still loading counts by the URL it is heading to.
- Before 2.1.0 the focus defaults were off, 09:00–17:00, weekdays. A stored schedule equal to that becomes all day, every day, once. This runs on worker start, not `onInstalled` (see above).

## Settings and flags

`src/dashboard.ts`, `src/flags.ts`, `src/core.ts`

- Only settings the user changed are stored. The rest follow their feature flag, so a later release can change a default for them.
- An empty or out-of-range number field keeps a sane value instead of saving 0 or NaN.
- `TABBY_FLAGS` parsing is strict. A typo fails the build instead of silently shipping the default.
- The compiler fails if an on/off setting has no flag.

## Export

`src/export.ts`

- A CSV cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading `'`. Page titles are untrusted, and spreadsheets run such cells as formulas.

## Build, release and gate

`scripts/`, `.githooks/`, `.github/workflows/ci.yml`, `playwright.config.ts`

- `zip -X` makes the ZIP the same wherever it is built.
- `test:release` runs the browser suite against the unzipped release, so what ships is what was tested.
- `bun run check` enforces:
  - TypeScript only.
  - The version only in `package.json`.
  - No pinned version in the README (`tabby-1.1.1` is the historical folder name, not a pin).
  - The flags table is current.
  - No comments.
- No CI since 2026-12-06 (development directive 25): one environment, and every tool runs on the Mac, so the pre-push hook (`scripts/gate.ts`) is the merge gate. `ci.yml` is a manual `workflow_dispatch` mirror. The Linux/macOS nightly matrix went with it; the gate runs on macOS only.
- The gate runs every step at once. Each browser step builds into its own folder under `work/gate/` and Playwright writes to its own output folder (`TABBY_PW_OUT`), so parallel suites never share `dist/`, `release/` or `test-results/`.
- The gate runs at most 8 browsers at once: evals 4, Playwright 3 workers per suite (3 spec files, so more workers sit idle), real Chrome 1. A browser step waits until its browsers fit. One browser per core (about 30 Chromiums on the 10-core Mac) failed evals' fixed waits every run.
  - Measured 2026-12-07, full gate, each run after 3 minutes of 1-minute load under 20. Every setting with evals at 6 or 10 browsers was red. Evals 4 / workers 3: at most 11 browsers (no cap) green 3/3 in 92–149s, peak load 55–103; 8 green 3/3 in 90–99s, peak load 40–50; 7 green 3/3 in 91–123s; 5 took 148s. 8 is the fastest and steadiest.
- The gate skips Markdown and `docs/` changes (owner's call, 2026-12-01): they can't change the extension. `bun run check` still checks README and PRODUCT.md rules on the next code change.
- Chromium can't start inside the Claude Code sandbox, where agents push. A full `bun run test` outside the sandbox on a clean tree records its passing browser steps under `.git/tabby-gate/<tree>.json`; the sandboxed hook accepts those steps for that exact tree and refuses the push otherwise.

## Tests and evals

`tests/`, `evals/`

- Google Chrome ignores `--load-extension`, so `tests/e2e` uses Playwright's Chromium (`TABBY_CHROMIUM_PATH` picks another build).
- The test HTTPS certificate is generated on each run, so nothing secret is committed.
- The proxy is bypassed so a corporate proxy can't fail a test.
- Tests reach the service worker through `extensionWorker`.
  - It waits until the worker is `activated` with `chrome.runtime` bound. Playwright hands over a worker as soon as Chromium starts it, still `parsed` with only `chrome.loadTimes`/`csi` (not even `setTimeout`); about 1 cold run in 14 stubbed `chrome.runtime.reload` there and failed with `Cannot set properties of undefined (setting 'reload')`.
  - It first opens a tab on Tabby's `manifest.json`. With no extension tab open, Chrome runs the extension's process at background priority, and on a busy Mac each worker call stalled for seconds (14 CPU hogs: worker ready in 31s, calls up to 19.5s; with the tab: 8ms and 1–2ms). The manifest tab runs no Tabby code, so it can't trigger the reload checks under test.
- After `launchUpdated` the install test reads the extension id from a Tabby page, not from `serviceworker` events. On a busy Mac the relaunched worker can start before Playwright attaches; it answers messages but never appears in `context.serviceWorkers()`, and waiting for the event hit the 45s timeout.
- The stale-worker tests open pages that Tabby's reload may close with `waitUntil: "commit"`. If the page closes while `goto` waits for load, Playwright 1.56 replies with a Response it already disposed, and the client throws `Object with guid response@… was not bound in the connection` outside the test's `catch`.
- `launchUpdated` clears the cached worker and starts from the fixed state, because what Chrome does after an automation reload differs between Chromium builds.
- `tests/e2e/harness.ts` checks for a built extension in `launch`, not when imported. `test:chrome` imports it only for the test servers, and in the gate it runs on a clean tree before anything has built `dist/`.
- `test:chrome` watches only `chrome://extensions` during the live update, because opening a Tabby page would itself trigger the reload under test.
- `test:chrome` fires Tabby's update alarm once instead of waiting a minute; the same check runs. It fires it only once because Chrome throttles alarms (about 30s apart), and firing again keeps pushing it back. Switching back to the old release is only setup, so it opens the dashboard, which checks at once.
- `test:chrome` saves screenshots in `work/chrome`, because Playwright clears `test-results/` when it starts.
- Eval answers describe correct behavior. Cases Tabby gets wrong today stay in the corpus (marked in `evals/baseline.json`), so the score shows real quality. Every user-reported wrong grouping, missed duplicate or wrongly closed tab becomes a case.
- In evals, hostnames don't resolve, so tabs keep their URL on an error page. Chrome's http→https upgrade is off, so `http` stays `http`.
- Evals run in 4 separate browsers at once. Settings are per profile, so cases in one browser must run one at a time.
- Grouping and dedupe evals wait until each new tab is `complete` with its URL (up to 10s) before organizing, not a fixed 900ms. On a cold gate with 8 browsers starting, one shard organized tabs that had no URL yet and three grouping cases read `null` (co.jp, port, localhost), a false regression that blocked a push (2026-12-07).
- Property tests print their seed on failure; `TABBY_SEED=<seed>` reproduces it.
- Chrome's name for arrow keys in shortcuts changed across versions ("Right" vs "Right Arrow"), so tests normalize it.

## Agent environment

`.claude/settings.json`, `scripts/setup.ts`

- Goal: an agent session finishes requested work with no permission prompts. Each setting fixes a failure measured by running the gate inside Claude Code's macOS sandbox (2026-12-02).
- Chromium and Google Chrome can't launch in the sandbox: it denies their Mach service registration (`bootstrap_check_in … Permission denied`). Every command that starts a browser is in `sandbox.excludedCommands`; `Bash(bun *)` and `Bash(bunx *)` keep them from prompting.
- `bun install` writes `~/.bun/install/cache`, which the sandbox denies (EPERM), so it is in `sandbox.filesystem.allowWrite`.
- The e2e harness binds `127.0.0.1` (`tests/e2e/harness.ts`), so `network.allowLocalBinding` is on. Playwright's two download hosts are allowed.
- `gh` fails certificate checks inside the sandbox (`x509: OSStatus -26276`), so it runs outside.
- `scripts/setup.ts` installs `bun.lock` and Chromium when missing. It runs on SessionStart and never blocks a session: a failure prints one line.

## HISTORY.md merges by union (2026-12-07)

`.gitattributes`

- Every change appends a section here, so whenever one in-flight branch landed, the next conflicted in this file and `land` ejected it; force push is denied, so the fix was a rebase under a new branch name. `HISTORY.md merge=union` keeps both sides' lines (development directive 25); two sections appended at once may lose the blank line between them.

## Configurable tab limit (2026-12-12)

`src/core.ts`, `src/service-worker.ts`, `public/dashboard.html`

- `focusLimit` replaces the fixed `FOCUS_TAB_LIMIT = 3`; the default stays 3, so existing users see no change.
- A stored value that is not a whole number from 1 to 50 reads as 3 (`normalizeFocusLimit`), so a hand-edited or corrupt setting can't disable the cap or close every tab.
- The number input clamps to 1–50 through the dashboard's shared `validNumber`; the worker normalizes again because storage is not trusted.
- It is a number, not an on/off feature, so it has no entry in `src/flags.ts`.

## Clear sessions and Clear saved (2026-12-12)

`src/core.ts`, `src/service-worker.ts`, `src/dashboard.ts`, `public/dashboard.html`

- Saved is not stored: it is derived from sessions (`savedUrls`). So Clear saved edits sessions, through the pure `removeSavedUrls`, instead of wiping a second list.
- Clear saved removes the listed URLs under the current filter from every session. For a URL saved from both kinds of window the filter lists it, so it goes from both; otherwise the list would not empty.
- Windows and sessions the clear itself leaves with no tabs are dropped; ones that were already empty are untouched. The dashboard sends the URLs the user confirmed, and the worker removes only those, so a save made while the dialog was open is not cleared unseen. Non-web tabs (`chrome://`) are never listed in Saved, so they stay.
- Both buttons confirm first because storage has no undo, and are disabled when there is nothing to clear.
