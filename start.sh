#!/bin/sh
# Starts the DNA Sequence Aligner web UI: builds the C++ engine if needed,
# picks a free port starting at 8000 and opens the browser.
cd "$(dirname "$0")" || exit 1
if ! command -v python3 >/dev/null 2>&1; then
  echo "python3 is required (macOS: xcode-select --install)" >&2
  exit 1
fi
exec python3 ui/server.py "$@"
