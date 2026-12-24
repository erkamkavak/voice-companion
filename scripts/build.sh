#!/usr/bin/env bash
# Builds the downloadable frontend for one T3 Code version.
# Usage: scripts/build.sh [T3 tag, default: newest stable] [checkout folder, default: build/t3code]
# The checkout is reset on every run, so only folders made by this script are accepted.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
upstream="https://github.com/pingdotgg/t3code.git"
version="${1:-$(git ls-remote --tags --sort=-v:refname "$upstream" 'v*' |
  sed -nE 's#.*refs/tags/(v[0-9]+\.[0-9]+\.[0-9]+)$#\1#p' | sed -n 1p)}"
src="${2:-$root/build/t3code}"
marker=".voice-companion-build"

if [ ! -d "$src" ]; then
  git clone --quiet --depth 1 --branch "$version" "$upstream" "$src"
  touch "$src/$marker"
elif [ ! -f "$src/$marker" ]; then
  echo "$src was not made by this script; refusing to reset it." >&2
  exit 1
fi

cd "$src"
git rev-parse --quiet --verify "refs/tags/$version" >/dev/null ||
  git fetch --quiet --depth 1 origin tag "$version" --no-tags
rm -rf apps/web/src/omnio-voice
git checkout --quiet --force "$version"
git checkout --quiet --force -- .

# -C1: one line around each change is enough, so more T3 updates go through by themselves.
git apply -C1 "$root/patches/voice.patch"
cp -R "$root/voice" apps/web/src/omnio-voice
node "$root/scripts/brand.mjs" "$src"

pnpm install --frozen-lockfile

# T3 nightlies can have type errors of their own in packages/, which voice never changes. Those are
# shown but do not stop the build; any other error, or a type-check that did not run, does.
if ! types="$(./node_modules/.bin/effect-tsgo tsc --noEmit -p apps/web/tsconfig.json 2>&1)"; then
  echo "$types"
  grep -q "^packages/.*error TS" <<<"$types" || exit 1
  if grep "error" <<<"$types" | grep -qv "^packages/"; then exit 1; fi
fi

(
  cd apps/web
  ../../node_modules/.bin/vp test run --project unit src/omnio-voice
  # The app compares APP_VERSION with its server's version.
  APP_VERSION="${version#v}" T3CODE_WEB_SOURCEMAP=0 ../../node_modules/.bin/vp build
)

out="$root/release/voice-companion"
rm -rf "$out"
mkdir -p "$out"
cp -R apps/web/dist/. "$out/"
cp LICENSE "$out/LICENSE-T3CODE.txt"
cp "$root/LICENSE" "$out/LICENSE.txt"
echo "Voice Companion $(cat "$root/VERSION") for T3 Code $version" >"$out/VERSION.txt"
rm -f "$root/release/voice-companion.zip"
(cd "$root/release" && zip -9 -qr voice-companion.zip voice-companion)
cat "$out/VERSION.txt"
