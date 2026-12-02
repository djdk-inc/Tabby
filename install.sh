#!/bin/sh
set -eu

REPO="djdk-inc/tabby"
say() { printf '%s\n' "$*"; }
fail() { printf 'Tabby install failed: %s\n' "$*" >&2; exit 1; }

command -v unzip >/dev/null 2>&1 || fail "unzip is not installed."

if [ -z "${TABBY_DIR:-}" ]; then
  if [ -f "$HOME/Downloads/tabby-1.1.1/manifest.json" ]; then TABBY_DIR="$HOME/Downloads/tabby-1.1.1"; else TABBY_DIR="$HOME/Tabby"; fi
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/tabby-install.XXXXXX")
trap 'rm -rf "$work"' EXIT INT TERM

if [ -n "${TABBY_ZIP:-}" ]; then
  [ -f "$TABBY_ZIP" ] || fail "no file at TABBY_ZIP=$TABBY_ZIP"
  cp "$TABBY_ZIP" "$work/tabby.zip"
else
  command -v curl >/dev/null 2>&1 || fail "curl is not installed."
  if [ -n "${TABBY_VERSION:-}" ]; then
    tag="v${TABBY_VERSION#v}"
  else
    tag=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" | sed 's#.*/tag/##')
    case "$tag" in v[0-9]*) ;; *) fail "could not find the latest release (got '$tag')." ;; esac
  fi
  say "Downloading Tabby ${tag#v}…"
  curl -fsSL "https://github.com/$REPO/releases/download/$tag/tabby-${tag#v}.zip" -o "$work/tabby.zip" \
    || fail "could not download tabby-${tag#v}.zip from the $tag release."
fi

mkdir "$work/unpacked"
unzip -q "$work/tabby.zip" -d "$work/unpacked" || fail "the download is not a valid ZIP."
new=$(find "$work/unpacked" -mindepth 2 -maxdepth 2 -name manifest.json -print | head -n 1)
[ -n "$new" ] || fail "the ZIP has no manifest.json."
new=$(dirname "$new")
grep -q '"name": *"Tabby"' "$new/manifest.json" || fail "the ZIP is not Tabby."
version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$new/manifest.json" | head -n 1)
[ -n "$version" ] || fail "the ZIP's manifest has no version."

first_install=1
[ -f "$TABBY_DIR/manifest.json" ] && first_install=0
if [ "$first_install" = 0 ]; then
  grep -q '"name": *"Tabby"' "$TABBY_DIR/manifest.json" || fail "$TABBY_DIR holds something other than Tabby; set TABBY_DIR to another folder."
  old=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$TABBY_DIR/manifest.json" | head -n 1)
fi
mkdir -p "$TABBY_DIR"

(cd "$new" && find . -type f ! -name manifest.json) | while IFS= read -r file; do
  mkdir -p "$TABBY_DIR/$(dirname "$file")"
  cp "$new/$file" "$TABBY_DIR/$file.tabby-new" && mv -f "$TABBY_DIR/$file.tabby-new" "$TABBY_DIR/$file"
done
(cd "$TABBY_DIR" && find . -type f ! -name manifest.json) | while IFS= read -r file; do
  [ -e "$new/$file" ] || rm -f "$TABBY_DIR/$file"
done
cp "$new/manifest.json" "$TABBY_DIR/manifest.json.tabby-new" && mv -f "$TABBY_DIR/manifest.json.tabby-new" "$TABBY_DIR/manifest.json"

if [ "$first_install" = 1 ]; then
  say ""
  say "Tabby $version is in $TABBY_DIR"
  say ""
  say "One-time Chrome setup (about 30 seconds):"
  say "  1. Open chrome://extensions in Chrome."
  say "  2. Turn on Developer mode (top right)."
  say "  3. Click Load unpacked and choose: $TABBY_DIR"
  say "  4. Optional: pin Tabby from the puzzle-piece Extensions menu."
  if command -v pbcopy >/dev/null 2>&1 && printf '%s' "$TABBY_DIR" | pbcopy 2>/dev/null; then
    say ""
    say "The folder path is on your clipboard: in the Load unpacked dialog press Cmd+Shift+G, then Cmd+V."
  fi
  say ""
  say "To update later, run this same command again."
elif [ "${old:-}" = "$version" ]; then
  say "Tabby $version is already installed in $TABBY_DIR."
else
  say "Updated Tabby ${old:-?} → $version in $TABBY_DIR."
  say "Tabby reloads itself within a minute (or as soon as you open its popup). Your sessions and settings are kept."
fi
