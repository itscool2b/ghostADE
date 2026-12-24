#!/bin/bash
# Throwaway: opens the real app on GitHub's Mac, walks through it with keys and presses, and photographs its window.
set -u
out="$RUNNER_TEMP/look"; mkdir -p "$out"
here="$(cd "$(dirname "$0")" && pwd)"; app="$PWD/target/debug/ghost"
swiftc -O "$here/press.swift" -o "$RUNNER_TEMP/press" || exit 1
press() { "$RUNNER_TEMP/press" "$pid" "$@"; }
{ sw_vers; system_profiler SPDisplaysDataType; echo "style: $(defaults read -g AppleInterfaceStyle 2>/dev/null || echo light)"; echo "reduce transparency: $(defaults read com.apple.universalaccess reduceTransparency 2>/dev/null || echo unset)"; } > "$out/mac.txt" 2>&1
cat "$out/mac.txt"
shot() { # shot <name>: the window alone, with its own corners
  local w; w="$(press window)" || { echo "no window for $1"; screencapture -x "$out/$1-screen.png"; return; }
  echo "$1: window $w"
  screencapture -x -o -l "${w%% *}" "$out/$1.png" || screencapture -x "$out/$1-screen.png"
}
dark() { osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $1" || echo "could not turn dark $1"; sleep 2; }
open_app() { # open_app <data folder> <log name>
  GHOST_DATA_DIR="$1" "$app" > "$out/$2.log" 2>&1 & pid=$!
  for _ in $(seq 200); do press window > /dev/null 2>&1 && break; sleep 0.05; done
}
close_app() { press front; press key 12 cmd; sleep 3; kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; }

# 1. A first launch from nothing, while the system is light.
open_app "$RUNNER_TEMP/look-first" first
for n in 01 02 03 04 05 06 07 08; do shot "first-$n"; sleep 0.35; done
sleep 4; press front; sleep 1; shot welcome-light
screencapture -x "$out/desktop-light.png"
dark true; shot welcome-dark; dark false; sleep 1; shot welcome-light-again
press key 36; sleep 4; shot setup-agents
press key 36; sleep 3; shot setup-project
press key 36; sleep 3; shot setup-extras
press key 36; sleep 1; shot leaving-1; sleep 1; shot leaving-2; sleep 3; shot after-setup
press key 53; sleep 2; shot start-light
press key 40 cmd; sleep 1.5; shot search-light; press key 53; sleep 1
press key 43 cmd; sleep 2; shot settings-light
dark true; shot settings-dark; press key 53; sleep 2; shot start-dark
dark false; sleep 1
close_app

# 2. A chat with the scripted agent, made by the smoke run, opened again as a person would.
bash .github/scripts/run-smoke.sh "$app" chat > "$out/smoke.log" 2>&1; echo "smoke: $?"; tail -3 "$out/smoke.log"
data="$(ls -dt "$RUNNER_TEMP"/*smoke*chat* 2>/dev/null | while read -r one; do [ -d "$one/profiles" ] && echo "$one" && break; done)"
echo "the smoke's data: $data"; ls "$RUNNER_TEMP"
if [ -n "$data" ]; then
  open_app "$data" chat; sleep 9; press front; sleep 1; shot chat-open
  press click -46 60; sleep 1; press click -46 34; sleep 3; shot chat-window
  press key 40 cmd; sleep 1.5; shot chat-search; press key 36; sleep 3; shot chat-light
  dark true; shot chat-dark
  press key 43 cmd; sleep 2; shot chat-settings-dark; press key 53; sleep 1
  dark false; shot chat-light-again
  close_app
fi
ls -la "$out"
exit 0
