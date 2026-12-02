# Tabby project instructions

## Development

- **TypeScript only.** Never write JavaScript unless there is no way around it; `bun run check` fails on any `.js`/`.mjs`/`.cjs` file.
- **Bun is the toolchain**: `bun install`, `bun run …`, `bun test`. Lockfile is `bun.lock`.
- `src/` is the extension's TypeScript; `public/` holds the manifest (no version), HTML, CSS and icons. `bun run build` bundles each page and the service worker into `dist/`, the loadable unpacked extension.
- Logic with non-obvious behavior lives as pure functions in `src/core.ts`; the service worker only wires those functions to `chrome.*` APIs.
- Tab-strip code tolerates the strip changing underneath it (tabs closing, groups vanishing, user dragging): a run skips the affected step rather than failing, and background listeners never leave uncaught rejections.
- **Tabby has real users. Nothing goes straight to `main`.** Work happens on a branch and lands through a pull request that passes CI; the owner merges. Never push to or merge into `main` yourself.

## Known errors

- Tabby records every unexpected failure (service worker, message handlers, background listeners, extension pages) and mirrors the log to `~/Downloads/tabby_errors.json`. Each entry has `message`, `source`, `stack`, `version`, `count`, `firstSeen`, and `lastSeen`; repeats share one entry.
- Expected, explained outcomes (`UserFacingError` in `src/errors.ts`) and tab-strip races that Tabby recovers from are not errors and stay out of the log.
- The log starts empty on each version update, so the file lists only errors seen since the installed release.
- "Fix the known errors" means: every entry in `~/Downloads/tabby_errors.json` has a test that reproduces it and now passes, the fix ships in a new release, and that release is installed into the user's unpacked Tabby folder. An entry that is not a bug becomes a `UserFacingError` or a recovered race instead.

## Testing

`bun run test` is the whole gate, and CI runs it on every PR. Done means it passes.

- **Repo rules** (`bun run check`) and **strict types** (`bun run typecheck`).
- **Unit tests** (`tests/unit/`, `bun test`) cover only pure logic whose behavior is not obvious from the code. Tests that restate config, constants, or library behavior are not kept.
- **Property tests** (`tests/unit/properties.test.ts`) check invariants over thousands of seeded random inputs, garbage included. A failure prints its seed; `TABBY_SEED=<seed>` reproduces it. Nightly CI runs 25× the inputs and repeats the browser suite 3× on Linux and macOS.
- **Evals** (`evals/`) score Tabby's decisions (grouping, duplicates, focus limit, schedule, saved list) on a realistic corpus written as the user would judge it. Expected values are *correct* behavior, so known gaps stay visible; `evals/baseline.json` records which cases pass. Any case that passed and now fails is a regression and fails CI. When a change makes a case pass, run `bun run evals --update` in the same PR. Every reported wrong grouping, missed duplicate, or wrongly closed tab becomes an eval case.
- **Browser tests** (`tests/e2e/`) load the real built extension and drive real `chrome.*` APIs; nothing is mocked. They never take over the user's screen: Playwright runs Chromium's new headless mode (`channel: "chromium"`), and a visible browser runs only when someone asks to watch (`TABBY_HEADED=1`). They never touch the network: real hosts used in tests (example.com, iana.org, x.com) resolve to a local HTTPS server (`tests/e2e/harness.ts`).
- A reported bug gets a test that fails before the fix and passes after it. Races get a randomized test (see the tab-strip layout test).
- Behavior automation cannot reach is named as untested in the PR, with a short manual check. Today that is: incognito (automation cannot turn on **Allow in Incognito**).

## Releases

- Every distributable build increments the semantic version: patch for fixes, minor for backward-compatible features, major for breaking changes. Docs- or test-only changes do not.
- The version is written in one place, `package.json`; the build stamps it into `dist/manifest.json`. It also appears in the README install steps, the ZIP filenames, and the `vMAJOR.MINOR.PATCH` tag.
- `README.md` is the only documentation and always describes the current behavior; there are no release-notes or test-report files.
- A release is a GitHub release on the tag, made after the release PR is merged, with `tabby-X.Y.Z.zip` (root folder `tabby-X.Y.Z/` holding the contents of `dist/`) and `tabby-source-X.Y.Z.zip` (`git archive` of the tag). Its description is a few lines of what changed. The install ZIP is extracted and the browser suite passes against it (`TABBY_EXTENSION_PATH=<extracted folder>`) before it is published. A published ZIP is never replaced.
- The owner's Chrome loads Tabby unpacked from `~/Downloads/tabby-1.1.1` (the folder name is historical: renaming it changes the extension ID and drops stored data). Installing a release means replacing that folder's contents with the extracted ZIP. Tabby notices the newer manifest on disk and reloads itself (`src/self-update.ts`: on worker start, every minute, and whenever the popup or dashboard opens). The install is confirmed when `~/Downloads/tabby_errors.json` shows the new `version`.
