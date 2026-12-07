# Tabby project instructions

Read the owner's directives first: https://github.com/djdk-inc/development

## Rules

- Tabby has real users. Work on a branch and open a PR. `main` moves only through `land` (see Gate). Never push to `main`.
- TypeScript only; `bun run check` fails on any `.js`/`.mjs`/`.cjs` file. Only exception: `install.sh` (shell, since installers have no Bun).
- No comments in code. Reasons go in HISTORY.md.
- Bun is the toolchain (`bun install`, `bun run …`, `bun test`); lockfile `bun.lock`.
- `src/` is the extension; `public/` holds the manifest (no version), HTML, CSS and icons. `bun run build` writes the loadable extension to `dist/`.
- Non-obvious logic is pure functions in `src/core.ts`. The service worker only wires them to `chrome.*` APIs.
- Tab-strip code survives the strip changing under it: skip the affected step, never fail. Background listeners never leave uncaught rejections.
- A PR that changes user-visible behavior updates `PRODUCT.md`.
- Least privilege. Add a permission only when a feature can't work without it. Prefer an optional permission, asked when the user turns the feature on. List each permission and its use in `PRODUCT.md` §16.
- Every on/off feature has one flag in `src/flags.ts` (`FLAG_REGISTRY`). Read flags through `FLAGS`; never hard-code a default. After a flag change, run `bun run flags:docs`.

## Environment

A Claude Code session here runs with no permission prompts. That holds when:

- `.claude/settings.json` is committed. It allows the toolchain hosts, local port binding and the bun cache, and denies pushes to `main`. It runs `gh` and every browser command (`bun run test`, `test:e2e`, `test:release`, `test:chrome`, `evals`, `package`, `bunx playwright`) outside the sandbox, covered by allow rules.
- The SessionStart hook has run `bun scripts/setup.ts`.
- Reasons: HISTORY.md, "Agent environment".

## Gate

- There is no CI. The pre-push hook is the gate.
- `git push` runs `.githooks/pre-push` (the shared wrapper) → `.githooks/gate` → `bun scripts/gate.ts --base <remote sha>`, in parallel: `bun install --frozen-lockfile` first, then check ‖ three typechecks ‖ unit (`bun test --parallel`, every core) ‖ real Chrome ‖ evals (4 browsers) ‖ browser suite (Playwright, 3 workers) ‖ release ZIP suite (3 workers). At most 8 browsers run at once; a browser step waits for free slots. Each step logs to `work/gate/<step>.log`.
- It runs what the diff touches: docs only run nothing; one test file runs that file; anything else runs everything. It prints `selection: none|partial|full`.
- Browsers can't start inside the Claude Code sandbox. There, browser steps pass only if `bun run test` (full gate, run outside the sandbox) passed on the same clean tree; otherwise the push is refused with that instruction.
- Never skip it: `--no-verify`, `LEFTHOOK=0`, `core.hooksPath` overrides and direct or force pushes to `main` are denied in `.claude/settings.json`. A SessionStart hook sets `core.hooksPath=.githooks`.
- `main` moves only through `land <branch...>`: it rebases the branches onto `origin/main`, runs this hook on the combined tree, and fast-forwards `main` only when green.
- A pushed, green branch is ready to land.
- A push of only deletes, notes or tags skips the gate. A green push of a clean HEAD writes the gate record `<git common dir>/land/gate/<sha>` that `land --auto` reads.

## Testing

`bun run test` runs the full gate. Done means it passes.

```sh
bun scripts/setup.ts  # dependencies from bun.lock, Chromium if missing
bun run test          # the full gate: everything below, in parallel
bun run test:release  # the browser suite against the packaged release ZIP
bun run test:chrome   # Google Chrome itself: install.sh, live update, restart, incognito
```

- Env: `TABBY_HEADED=1` shows the browser and adds the audible-tab test. `TABBY_CHROMIUM_PATH` sets the browser-suite binary; `TABBY_CHROME_PATH` the Chrome for `test:chrome`. `TABBY_SEED=<seed>` replays a property-test failure. `TABBY_EVAL_SHARDS` sets eval browsers (default 4). The gate also reads `TABBY_PW_WORKERS` (Playwright workers, default 3) and `TABBY_GATE_BROWSERS` (browsers at once, default 8).
- Flake hunt, by hand: `TABBY_PROPERTY_RUNS=50000 bun run test:unit` and `bun run build && bunx playwright test --repeat-each=3`.
- Verification is evals and browser tests. Unit tests are not.
- Unit tests (`tests/unit/`) cover only non-obvious pure logic. Delete tests that restate config, constants or library behavior.
- Evals (`evals/`) drive the built extension in Chromium as a user would, never `src/core` directly. Expected values are correct behavior, so known gaps stay visible.
- `evals/baseline.json` records passing cases. A case that regresses fails the gate. When a case starts passing, run `bun run evals --update` in that PR.
- Every reported wrong grouping, missed duplicate or wrongly closed tab becomes an eval case.
- Browser tests (`tests/e2e/`) use the real extension and real `chrome.*` APIs; nothing is mocked. They run headless (`channel: "chromium"`) and offline: test hosts resolve to a local HTTPS server (`tests/e2e/harness.ts`).
- Installer tests run `install.sh` against local ZIPs in throwaway home folders.
- Real Chrome tests (`tests/chrome/update.ts`) cover what only real Chrome shows. Their one network access is the previous release download.
- A reported bug gets a test that fails before the fix. A race gets a randomized test.
- A PR names behavior automation cannot reach, with a manual check. Today there is none.

## Known errors

- Tabby logs unexpected failures in its storage. **Settings → Save error log** saves them as `tabby_errors.json` (format: `PRODUCT.md` §13).
- A `UserFacingError` (`src/errors.ts`) or a recovered tab-strip race is not an error.
- "Fix the known errors" is done when every entry has a passing reproducing test, the fix is released, and that release is installed in the user's Tabby folder. A non-bug entry becomes a `UserFacingError` or a recovered race.

## Releases

- Every distributable build bumps the semver: patch fixes, minor features, major breaks. Docs- or test-only changes don't.
- The version lives only in `package.json`. The build stamps it into `dist/manifest.json`, the ZIP names and the `vMAJOR.MINOR.PATCH` tag. README never pins one.
- No release-notes or test-report files.
- `bun run package` writes `release/tabby-X.Y.Z.zip` (root `tabby-X.Y.Z/` holding `manifest.json`) and `release/tabby-source-X.Y.Z.zip` (`git archive`).
- `bun run test:release` must pass before publishing.
- After the release PR merges, publish a GitHub release on the tag with both ZIPs and a few lines on what changed. Never replace a published ZIP.
- The owner's Tabby lives in `~/Downloads/tabby-1.1.1`. Never rename it: that changes the extension ID and drops stored data.
- An install is confirmed when `chrome://extensions` (or a saved error log) shows the new version.
