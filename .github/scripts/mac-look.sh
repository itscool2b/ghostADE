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


id=si.auracode.desktop
clear_box() { press key 0 cmd; sleep 0.3; press key 51; sleep 0.5; } # all of it, then backspace
typed='git log --oneline -- src "it'"'"'s" recat teh'
skip() { press click -64 72; sleep 3; esc; sleep 1; }                # setup left, then the tour's offer

# 1. A first launch in light: setup left at once, the folded sidebar, Search, and what is typed.
dark false
open_app "$RUNNER_TEMP/look-first" first; sleep 6; press front; sleep 1
skip; shot start-light
press key 42 cmd; sleep 1.2; shot folded-light
press click 46 66; sleep 1.2; shot unfolded-light                   # the button under the lights
find_it theme; shot search-theme-light; esc; esc
press key 45 cmd; sleep 2; press type "$typed"; sleep 2; shot typed-new; clear_box
close_app
{ echo "the app's own settings:"; defaults read "$id" 2>&1 | head -40; echo "the system's:"; for k in NSAutomaticDashSubstitutionEnabled NSAutomaticQuoteSubstitutionEnabled NSAutomaticSpellingCorrectionEnabled NSAutomaticCapitalizationEnabled NSAutomaticPeriodSubstitutionEnabled; do echo "$k $(defaults read -g $k 2>&1 | tail -1)"; done; } >> "$out/mac.txt"
for where in "$id" ghost; do for k in NSAutomaticDashSubstitutionEnabled NSAutomaticQuoteSubstitutionEnabled WebAutomaticDashSubstitutionEnabled WebAutomaticQuoteSubstitutionEnabled; do defaults write "$where" "$k" -bool false; done; done; killall cfprefsd; sleep 1
open_app "$RUNNER_TEMP/look-first" first-again; sleep 6; press front; sleep 1; esc
press key 45 cmd; sleep 2; press type "$typed"; sleep 2; shot typed-new-off; clear_box
close_app
for where in "$id" ghost; do for k in NSAutomaticDashSubstitutionEnabled NSAutomaticQuoteSubstitutionEnabled WebAutomaticDashSubstitutionEnabled WebAutomaticQuoteSubstitutionEnabled; do defaults delete "$where" "$k"; done; done; killall cfprefsd; sleep 1

# 2. A chat with the scripted agent, made by the smoke run, opened again as a person would.
bash .github/scripts/run-smoke.sh "$app" chat > "$out/smoke.log" 2>&1; echo "smoke: $?"; tail -3 "$out/smoke.log"
data="$(ls -dt "$RUNNER_TEMP"/*smoke*chat* 2>/dev/null | while read -r one; do [ -d "$one/profiles" ] && echo "$one" && break; done)"
echo "the smoke's data: $data"
if [ -n "$data" ]; then
  open_app "$data" chat; sleep 7; press front; sleep 1; skip
  press key 18 cmd; sleep 3; shot chat-light                       # the first chat in the sidebar
  find_it echo; shot chat-search-light; esc; esc
  press key 50 cmd; sleep 5; press type "ls -la"; sleep 1; shot chat-terminal-light; press key 50 cmd; sleep 1.5
  press key 11 cmd shift; sleep 4; shot chat-browser-light; press key 11 cmd shift; sleep 1.5
  press key 38 cmd; sleep 2; shot chat-context-light; press key 38 cmd; sleep 1.5
  press key 42 cmd; sleep 1.2; shot chat-folded-light; press key 42 cmd; sleep 1
  press click 90 109; sleep 2.5; shot dashboard-light; esc
  press click 90 141; sleep 2.5; shot automations-light; esc
  press click 90 173; sleep 2.5; shot customize-light; esc
  press key 43 cmd; sleep 2; press click 90 220; sleep 1.5; shot appearance-light; esc
  dark true; press key 18 cmd; sleep 2; shot chat-dark; screen desktop-chat-dark
  press key 50 cmd; sleep 3; shot chat-terminal-dark; press key 50 cmd; sleep 1.5
  press key 11 cmd shift; sleep 3; shot chat-browser-dark; press key 11 cmd shift; sleep 1.5
  press click 90 109; sleep 2.5; shot dashboard-dark; esc
  size 960 640
  shot small-chat-dark; press key 50 cmd; sleep 3; shot small-terminal-dark; press key 50 cmd; sleep 1.5
  press key 11 cmd shift; sleep 3; shot small-browser-dark; press key 11 cmd shift; sleep 1.5
  press click 90 109; sleep 2.5; shot small-dashboard-dark; esc
  dark false; shot small-chat-light; find_it echo; shot small-search-light; esc; esc
  press key 45 cmd; sleep 2; shot small-newchat-light
  size 1920 1050; shot large-newchat-light; press key 18 cmd; sleep 2; shot large-chat-light
  close_app
fi
ls -la "$out"
exit 0
