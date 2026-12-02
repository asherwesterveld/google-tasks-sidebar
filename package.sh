#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

VERSION="$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' manifest.json | head -n 1)"
mkdir -p dist
OUT="dist/google-tasks-sidebar-${VERSION}.xpi"

git archive --format=zip --output="$OUT" HEAD \
  manifest.json \
  background.js \
  icons \
  sidebar \
  content

echo "Built $OUT"
