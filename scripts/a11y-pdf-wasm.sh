#!/usr/bin/env bash
# Builds a11y-pdf's WebAssembly packages (@a11y-pdf/render-wasm and @a11y-pdf/checker) into vendor/a11y-pdf, where
# the editor demo (vite.demo.config.js) takes them from. They are not on npm yet; when they are, they become
# dev dependencies and this script goes away.
#   scripts/a11y-pdf-wasm.sh              the commit below, cloned from GitHub
#   A11Y_PDF_DIR=../a11y-pdf scripts/…    a local checkout, as it is
# Needs Rust (rustup), clang and git.
set -euo pipefail
cd "$(dirname "$0")/.."

# a11y-pdf 0.3.0, with variable fonts drawn at their weight (Google Fonts sends them to browsers)
REF=2d5af6f82f8cf004a10fad48528e965198f0b5df
OUT="$PWD/vendor/a11y-pdf"

if [ -n "${A11Y_PDF_DIR:-}" ]; then
  src="$(cd "$A11Y_PDF_DIR" && pwd)"
  ref=local
else
  ref="$REF"
  if [ "$(cat "$OUT/REF" 2>/dev/null)" = "$ref" ]; then
    echo "✓ vendor/a11y-pdf is up to date ($ref)"
    exit 0
  fi
  src="$(mktemp -d)"
  trap 'rm -rf "$src"' EXIT
  git -C "$src" init -q
  git -C "$src" fetch -q --depth 1 https://github.com/jgermade/a11y-pdf.git "$ref"
  git -C "$src" checkout -q FETCH_HEAD
fi

(cd "$src" && rustup target add wasm32-unknown-unknown)
"$src/packages/render-wasm/build.sh"
"$src/packages/checker/build.sh"

version="$(sed -n '/^\[workspace.package\]/,/^\[/s/^version = "\(.*\)"/\1/p' "$src/Cargo.toml")"
test -n "$version"
rm -rf "$OUT"
mkdir -p "$OUT/render-wasm" "$OUT/checker"
(cd "$src/packages/render-wasm" && cp -r package.json index.js index.d.ts worker.js a11y_pdf.wasm fonts "$OUT/render-wasm/")
(cd "$src/packages/checker" && cp package.json index.js index.d.ts a11y_pdf_checker.wasm "$OUT/checker/")
cp "$src/LICENSE" "$src/NOTICE.md" "$OUT/"
echo "export const version = '$version'" > "$OUT/version.js"
echo "$ref" > "$OUT/REF"
echo "✓ vendor/a11y-pdf: a11y-pdf $version ($ref)"
