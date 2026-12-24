#!/bin/bash
# Throwaway: opens the real app on GitHub's Mac, walks through it with keys and presses, and photographs its window.
# The second walk: what the first one found, the glass, the smallest window, and the panes beside a chat.
set -u
out="$RUNNER_TEMP/look"; mkdir -p "$out"
here="$(cd "$(dirname "$0")" && pwd)"; app="$PWD/target/debug/ghost"; pid=1
swiftc -O "$here/press.swift" -o "$RUNNER_TEMP/press" || exit 1
press() { "$RUNNER_TEMP/press" "$pid" "$@"; }
{ sw_vers; echo "style: $(defaults read -g AppleInterfaceStyle 2>/dev/null || echo light)"; press glass
  echo "protection: $(csrutil status)"
  dyld_info -exports /System/Library/PrivateFrameworks/UniversalAccess.framework/UniversalAccess 2>/dev/null | grep -i transpar
  dyld_info -exports /System/Library/PrivateFrameworks/UniversalAccess.framework/Versions/A/Libraries/libUAPreferences.dylib 2>/dev/null | grep -i transpar
  defaults write com.apple.universalaccess reduceTransparency -bool false && echo "written as the person"
  sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" reduceTransparency -bool false && echo "written as root"
  sudo -n chown "$USER" "$HOME/Library/Preferences/com.apple.universalaccess.plist"
  killall cfprefsd; sleep 2; echo "after the preference:"; press glass
  press glass-on; sleep 1; echo "after the function:"; press glass
  killall Dock; sleep 3
} > "$out/mac.txt" 2>&1
cat "$out/mac.txt"
shot() { # shot <name>: the window alone, with its own corners
  local w; w="$(press window)" || { echo "no window for $1"; screencapture -x "$out/$1-screen.png"; return; }
  echo "$1: window $w"
  screencapture -x -o -l "${w%% *}" "$out/$1.png" || screencapture -x "$out/$1-screen.png"
}
screen() { screencapture -x "$out/$1.png"; } # the whole screen: glass is only drawn there as it is seen
dark() { osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $1" || echo "could not turn dark $1"; sleep 2; }
open_app() { # open_app <data folder> <log name>
  GHOST_DATA_DIR="$1" "$app" > "$out/$2.log" 2>&1 & pid=$!
  for _ in $(seq 200); do press window > /dev/null 2>&1 && break; sleep 0.05; done
}
close_app() { press front; press key 12 cmd; sleep 3; kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; }
find_it() { press key 40 cmd; sleep 1.2; press type "$1"; sleep 1.6; } # Search, with words in it
esc() { press key 53; sleep 1; }
size() { echo "size $1 $2: $(press size "$1" "$2")"; sleep 1.5; }

# 1. A first launch while the system is dark, over a real desktop: glass, if the system shows any.
dark true
open_app "$RUNNER_TEMP/look-first" first
for n in 01 02 03 04 05 06; do shot "first-dark-$n"; sleep 0.35; done
sleep 4; press front; sleep 1; shot welcome-dark; screen desktop-welcome-dark
press key 36; sleep 4; shot setup-agents-dark
press key 36; sleep 3; shot setup-project-dark
press key 36; sleep 3; shot setup-extras-dark; screen desktop-extras-dark
dark false; sleep 1; shot setup-extras-light
press key 36; sleep 5; shot after-setup
esc; sleep 1; shot start-light
press key 42 cmd; sleep 1.2; shot collapsed-light; press key 42 cmd; sleep 1
find_it theme; shot search-theme-light; esc; esc
press key 43 cmd; sleep 2; shot settings-light; esc
dark true; shot start-dark; screen desktop-start-dark
press key 42 cmd; sleep 1.2; shot collapsed-dark; press key 42 cmd; sleep 1
press key 43 cmd; sleep 2; shot settings-dark; screen desktop-settings-dark; esc
size 960 640
shot small-start-dark; press key 43 cmd; sleep 2; shot small-settings-dark; esc
find_it dash; shot small-search-dark; esc; esc
dark false
close_app

# 2. A chat with the scripted agent, made by the smoke run, opened again as a person would.
bash .github/scripts/run-smoke.sh "$app" chat > "$out/smoke.log" 2>&1; echo "smoke: $?"; tail -3 "$out/smoke.log"
data="$(ls -dt "$RUNNER_TEMP"/*smoke*chat* 2>/dev/null | while read -r one; do [ -d "$one/profiles" ] && echo "$one" && break; done)"
echo "the smoke's data: $data"
if [ -n "$data" ]; then
  open_app "$data" chat; sleep 8; press front; sleep 1; esc
  press key 18 cmd; sleep 3; shot chat-light                       # the first chat in the sidebar
  find_it echo; shot chat-search-light; esc; esc
  press key 50 cmd; sleep 5; shot chat-terminal-light; press key 50 cmd; sleep 1.5
  press key 11 cmd shift; sleep 4; shot chat-browser-light; press key 11 cmd shift; sleep 1.5
  press key 38 cmd; sleep 2; shot chat-context-light; press key 38 cmd; sleep 1.5
  press key 42 cmd; sleep 1.2; shot chat-collapsed-light; press key 42 cmd; sleep 1
  press click 60 77; sleep 2; shot dashboard-light; esc
  press click 60 100; sleep 2; shot automations-light; esc
  press click 60 124; sleep 2; shot customize-light; esc
  dark true; press key 18 cmd; sleep 2; shot chat-dark; screen desktop-chat-dark
  press key 50 cmd; sleep 3; shot chat-terminal-dark; press key 50 cmd; sleep 1.5
  press key 11 cmd shift; sleep 3; shot chat-browser-dark; press key 11 cmd shift; sleep 1.5
  size 960 640
  shot small-chat-dark; press key 50 cmd; sleep 3; shot small-terminal-dark; press key 50 cmd; sleep 1.5
  press key 11 cmd shift; sleep 3; shot small-browser-dark; press key 11 cmd shift; sleep 1.5
  dark false; shot small-chat-light; find_it echo; shot small-search-light; esc; esc
  press key 45 cmd; sleep 2; shot small-newchat-light
  size 1920 1050; shot large-newchat-light; press key 18 cmd; sleep 2; shot large-chat-light
  close_app
fi
rm -f "$out"/*-screen.png.tmp; ls -la "$out"
exit 0
