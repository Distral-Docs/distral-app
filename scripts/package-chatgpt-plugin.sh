#!/usr/bin/env bash
# Builds dist/distral-docs-chatgpt-<version>.zip for the OpenAI developer dashboard.
set -euo pipefail
cd "$(dirname "$0")/.."
src=plugins/chatgpt
if grep -q REPLACE_WITH_VIDEO_URL "$src/plugin.json"; then
  echo "Set review.demo_recording_url in $src/plugin.json to the walkthrough video first." >&2
  exit 1
fi
version="$(node -p "require('./$src/plugin.json').version")"
mkdir -p dist
out="dist/distral-docs-chatgpt-$version.zip"
rm -f "$out"
(cd "$src" && zip -qr -X "../../$out" plugin.json mcp.json skills assets)
echo "$out"
