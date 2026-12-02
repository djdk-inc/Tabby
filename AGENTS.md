# Tabby project instructions

## Development

- **TypeScript only.** Never write JavaScript unless there is no way around it; `bun run check` fails on any `.js`/`.mjs`/`.cjs` file. The one exception is `install.sh`, which is shell because the person installing has no Bun.
- **Bun is the toolchain**: `bun install`, `bun run …`, `bun test`. Lockfile is `bun.lock`.
- `src/` is the extension's TypeScript; `public/` holds the manifest (no version), HTML, CSS and icons. `bun run build` bundles each page and the service worker into `dist/`, the loadable unpacked extension.
- Logic with non-obvious behavior lives as pure functions in `src/core.ts`; the service worker only wires those functions to `chrome.*` APIs.
- Tab-strip code tolerates the strip changing underneath it (tabs closing, groups vanishing, user dragging): a run skips the affected step rather than failing, and background listeners never leave uncaught rejections.
- `PRODUCT.md` lists every user-visible behavior. A PR that changes behavior updates it.
- **Every feature that can be switched on or off has one flag** in `src/flags.ts` (`FLAG_REGISTRY`); the flag is its default for users who have not chosen. Settings defaults, build overrides (`TABBY_FLAGS="name=true"`), the flipped-build browser test, and the PRODUCT.md table (`bun run flags:docs`) all derive from the registry. The compiler rejects an on/off setting without a flag, and `bun run check` fails when the PRODUCT.md table is stale. Read flags through `FLAGS`; never hard-code a default. Saving a setting stores only that choice, so untouched settings keep following their flags.
- **Tabby has real users. Nothing goes straight to `main`.** Work happens on a branch and lands through a pull request that passes CI; the owner merges. Never push to or merge into `main` yourself.

## Known errors

- Tabby records every unexpected failure (service worker, message handlers, background listeners, extension pages) and mirrors the log to `~/Downloads/tabby_errors.json`. Each entry has `message`, `source`, `stack`, `version`, `count`, `firstSeen`, and `lastSeen`; repeats share one entry.
- Expected, explained outcomes (`UserFacingError` in `src/errors.ts`) and tab-strip races that Tabby recovers from are not errors and stay out of the log.
- The log starts empty on each version update, so the file lists only errors seen since the installed release.
- "Fix the known errors" means: every entry in `~/Downloads/tabby_errors.json` has a test that reproduces it and now passes, the fix ships in a new release, and that release is installed into the user's unpacked Tabby folder. An entry that is not a bug becomes a `UserFacingError` or a recovered race instead.

## Testing

`bun run test` is the whole gate, and CI runs it on every PR. Done means it passes.

```sh
bun install
bunx playwright install chromium
bun run test          # check, typecheck, unit, evals, browser suite, in order
bun run test:release  # the browser suite against the packaged release ZIP
bun run test:chrome   # Google Chrome itself: install.sh, live update, restart, incognito
```

`bun run build` writes the loadable extension to `dist/`. `TABBY_HEADED=1` shows the browser (it also runs the audible-tab test); `TABBY_CHROMIUM_PATH` picks a Chromium or Chrome for Testing binary for the browser suite, `TABBY_CHROME_PATH` the Google Chrome for `test:chrome`. CI also runs nightly on Linux and macOS with three repeats to catch flaky tests.

- **Repo rules** (`bun run check`) and **strict types** (`bun run typecheck`).
- **Unit tests** (`tests/unit/`, `bun test`) cover only pure logic whose behavior is not obvious from the code. Tests that restate config, constants, or library behavior are not kept.
- **Property tests** (`tests/unit/properties.test.ts`) check invariants over thousands of seeded random inputs, garbage included. A failure prints its seed; `TABBY_SEED=<seed>` reproduces it. Nightly CI runs 25× the inputs and repeats the browser suite 3× on Linux and macOS.
- **Evals** (`evals/`) score Tabby's decisions (grouping, duplicates, focus limit, schedule, saved list) on a realistic corpus written as the user would judge it. Each case runs through the built extension in Chromium the way a user would meet it (open the tabs, Organize, read the group; open the dashboard, pick a filter, read the list), never by calling `src/core` directly. Cases run in 4 browsers at once (`TABBY_EVAL_SHARDS`). Expected values are *correct* behavior, so known gaps stay visible; `evals/baseline.json` records which cases pass. Any case that passed and now fails is a regression and fails CI. When a change makes a case pass, run `bun run evals --update` in the same PR. Every reported wrong grouping, missed duplicate, or wrongly closed tab becomes an eval case.
- **Browser tests** (`tests/e2e/`) load the real built extension and drive real `chrome.*` APIs; nothing is mocked. They never take over the user's screen: Playwright runs Chromium's new headless mode (`channel: "chromium"`), and a visible browser runs only when someone asks to watch (`TABBY_HEADED=1`). They never touch the network: real hosts used in tests (example.com, iana.org, x.com) resolve to a local HTTPS server (`tests/e2e/harness.ts`).
- **Installer tests** run `install.sh` for real against local ZIPs in throwaway home folders; `tests/e2e/install.spec.ts` checks an in-place folder update keeps sessions, settings and the extension ID.
- A reported bug gets a test that fails before the fix and passes after it. Races get a randomized test (see the tab-strip layout test).
- **Real Chrome tests** (`tests/chrome/update.ts`, `bun run test:chrome`) take the path users take: Google Chrome itself, `install.sh`, and the published previous release (its download is the suite's only network access). Tabby is installed with `Extensions.loadUnpacked`, which Chrome treats like **Load unpacked**, so it reloads itself instead of unloading. The suite checks the live update with no click, the update-while-closed restart, the error log and `tabby_errors.json`, and incognito save and restore after a real click on **Allow in Incognito**. It runs headless; `TABBY_HEADED=1` to watch. CI runs it on every PR. Behavior that only shows in real Chrome (its own download handling, for one) gets its test here.
- Behavior automation cannot reach is named as untested in the PR, with a short manual check. Today nothing is on that list.

## Releases

- Every distributable build increments the semantic version: patch for fixes, minor for backward-compatible features, major for breaking changes. Docs- or test-only changes do not.
- The version is written in one place, `package.json`; the build stamps it into `dist/manifest.json`. It also appears in the ZIP filenames and the `vMAJOR.MINOR.PATCH` tag. The README never pins a version (`bun run check` enforces it).
- `README.md` describes the current behavior for users, `PRODUCT.md` lists every feature in detail; there are no release-notes or test-report files.
- `bun run package` writes `release/tabby-X.Y.Z.zip` (root folder `tabby-X.Y.Z/` holding `manifest.json`) and `release/tabby-source-X.Y.Z.zip` (`git archive`). `bun run test:release` unzips the install ZIP and runs the browser suite against it; it must pass before publishing. A release is a GitHub release on the tag with both ZIPs, made after the release PR is merged, with a few lines of what changed. A published ZIP is never replaced.
- Users install and update with `install.sh` (it reads the latest release). The owner's Chrome loads Tabby unpacked from `~/Downloads/tabby-1.1.1` (the folder name is historical: renaming it changes the extension ID and drops stored data), and the installer updates that folder in place. Tabby notices the newer manifest on disk and reloads itself (`src/self-update.ts`: on worker start, every minute, and whenever the popup or dashboard opens). The build stamps its version into the code, so a worker still running old code after an update and a restart is detected and reloaded once per version. The install is confirmed when `~/Downloads/tabby_errors.json` shows the new `version`.
