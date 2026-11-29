#!/usr/bin/env bash
# Publishes the pages in docs/wiki to the repository's GitHub wiki.
# Run from the repository root:  ./docs/wiki/publish.sh
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
wiki="${TMPDIR:-/tmp}/flag-responder.wiki"
if [ -d "$wiki/.git" ]; then git -C "$wiki" pull --quiet; else git clone --quiet https://github.com/DaZeDLooN/flag-responder.wiki.git "$wiki"; fi
cp "$src"/*.md "$wiki"/
git -C "$wiki" add -A
if [ -n "$(git -C "$wiki" status --porcelain)" ]; then
  git -C "$wiki" commit --quiet -m "Update wiki from docs/wiki"
  git -C "$wiki" push --quiet
  echo "Wiki updated: https://github.com/DaZeDLooN/flag-responder/wiki"
else
  echo "Wiki already up to date."
fi
