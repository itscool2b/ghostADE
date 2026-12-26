#!/bin/bash
# Throwaway: a real Japanese input method in the app's pages, in the web view of this Mac.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; tools="$RUNNER_TEMP/tools"; mkdir -p "$out" "$tools"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
{ sw_vers; echo "Safari $(defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString)"; uname -m; } | tee "$out/mac.txt"
swiftc -O "$kit/ime.swift" -o "$tools/ime" 2>&1 | grep -E "error" | head -20
[ -x "$tools/ime" ] || exit 1
serve() { ( cd "$1/apps/desktop" && node node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$2" --strictPort > "$out/vite-$2.txt" 2>&1 & ); }
serve . 1450
git fetch --depth 1 origin "$BEFORE" && git worktree add --detach "$RUNNER_TEMP/before" "$BEFORE" \
  && ( cd "$RUNNER_TEMP/before" && pnpm install --frozen-lockfile --filter "@ghost/desktop..." > "$out/install.txt" 2>&1 )
serve "$RUNNER_TEMP/before" 1451
for port in 1450 1451; do for _ in $(seq 60); do curl -fs "http://127.0.0.1:$port/" > /dev/null && break; sleep 1; done; done
within 420 "$tools/ime" http://127.0.0.1:1450 http://127.0.0.1:1451 "$out" 2>&1 | tee "$out/report.txt"
ls "$out"
