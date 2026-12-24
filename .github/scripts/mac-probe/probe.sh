#!/bin/bash
# Throwaway: what the system's own WebKit does on this Mac, asked in a window of it.
set -u
out="$RUNNER_TEMP/look"; mkdir -p "$out"
here="$(cd "$(dirname "$0")" && pwd)"
sw_vers
defaults read /System/Library/Frameworks/WebKit.framework/Resources/Info.plist CFBundleVersion
(cd apps/desktop && pnpm exec vite > "$out/vite.log" 2>&1) & server=$!
swiftc "$here/probe.swift" -o "$RUNNER_TEMP/probe" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$here/Info.plist" 2>&1 | grep -A4 "error:"
[ -x "$RUNNER_TEMP/probe" ] || exit 1
within() { perl -e 'alarm shift; exec @ARGV' "$@"; } # nothing here may hang
words='one  two. and i teh "q" -- x end'
{ echo "typed: $words"
  within 30 "$RUNNER_TEMP/probe" type web "$words"
  within 30 "$RUNNER_TEMP/probe" type web,argument "$words"
  echo "with the system's switch written down as on:"
  defaults write -g NSAutomaticPeriodSubstitutionEnabled -bool true; sleep 1
  within 30 "$RUNNER_TEMP/probe" type web "$words"
  within 30 "$RUNNER_TEMP/probe" type web,argument "$words"
  defaults delete -g NSAutomaticPeriodSubstitutionEnabled
} 2>&1 | tee "$out/typed.log"
for _ in $(seq 60); do curl -s -m 5 -o /dev/null "http://localhost:1420/" && break; sleep 0.3; done
sed "s#LOOK#$out#g" "$here/steps.txt" > "$RUNNER_TEMP/steps.txt"
within 240 "$RUNNER_TEMP/probe" steps "$RUNNER_TEMP/steps.txt" 2>&1 | tee "$out/steps.log"
kill "$server"
exit 0
