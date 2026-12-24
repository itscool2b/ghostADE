#!/bin/bash
# Throwaway: opens the real app on GitHub's Mac, walks through it with keys and presses, and photographs its window.
# The fourth walk: typing left alone, New chat, Settings in the smallest window, the lights, and what opens (whole, in place).
set -u
out="$RUNNER_TEMP/look"; mkdir -p "$out/burst"
here="$(cd "$(dirname "$0")" && pwd)"; app="$PWD/target/debug/ghost"; pid=1
for one in press wheel burst ax; do swiftc -O "$here/$one.swift" -o "$RUNNER_TEMP/$one" > "$out/$one.txt" 2>&1 & done; wait
for one in press wheel burst ax; do [ -x "$RUNNER_TEMP/$one" ] || { echo "$one was not built:"; grep error "$out/$one.txt"; }; done
[ -x "$RUNNER_TEMP/press" ] || exit 1
press() { "$RUNNER_TEMP/press" "$pid" "$@"; }
wheel() { "$RUNNER_TEMP/wheel" "$pid" "$@"; }
ax() { "$RUNNER_TEMP/ax" "$pid" "$@"; }
burst() { local name="$1"; shift; "$RUNNER_TEMP/burst" "$pid" "$out/burst/$name" 18 45 "$@"; } # burst <name> key <code> | click <x> <y>
{ sw_vers; echo "style: $(defaults read -g AppleInterfaceStyle 2>/dev/null || echo light)"; press glass
  defaults write com.apple.universalaccess reduceTransparency -bool false && echo "written as the person"
  sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" reduceTransparency -bool false && echo "written as root"
  sudo -n chown "$USER" "$HOME/Library/Preferences/com.apple.universalaccess.plist"
  killall cfprefsd; sleep 2; press glass-on; sleep 1; echo "after the function:"; press glass
  killall Dock; sleep 3
  for k in NSAutomaticDashSubstitutionEnabled NSAutomaticQuoteSubstitutionEnabled NSAutomaticSpellingCorrectionEnabled NSAutomaticCapitalizationEnabled NSAutomaticPeriodSubstitutionEnabled; do echo "$k $(defaults read -g $k 2>&1 | tail -1)"; done
} > "$out/mac.txt" 2>&1
cat "$out/mac.txt"
shot() { # shot <name>: the window alone, with its own corners
  local w; w="$(press window)" || { echo "no window for $1"; screencapture -x "$out/$1-screen.png"; return; }
  echo "$(date +%T) $1: window $w"
  screencapture -x -o -l "${w%% *}" "$out/$1.png" || screencapture -x "$out/$1-screen.png"
}
dark() { osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $1" || echo "could not turn dark $1"; sleep 2; }
open_app() { # open_app <data folder> <log name>
  GHOST_DATA_DIR="$1" "$app" > "$out/$2.log" 2>&1 & pid=$!
  for _ in $(seq 200); do press window > /dev/null 2>&1 && break; sleep 0.05; done
}
close_app() { press front; press key 12 cmd; sleep 3; kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; }
find_it() { press key 40 cmd; sleep 1.2; press type "$1"; sleep 1.6; } # Search, with words in it
esc() { press key 53; sleep 1; }
size() { echo "size $1 $2: $(press size "$1" "$2")"; sleep 1.5; }
clear_box() { press key 0 cmd; sleep 0.3; press key 51; sleep 0.5; } # all of it, then backspace
skip() { press click -64 72; sleep 3; esc; sleep 1; }                # setup left, then the tour's offer
# Two hyphens, straight quotes, a word the system would correct with more behind it, and two spaces.
typed='git log --oneline -- src "it'"'"'s" recat teh end  of it'
said() { { echo "$1 typed: $typed"; echo "$1 holds: $(ax value)"; } | tee -a "$out/typed.txt"; }
opens() { # opens <name> <words of a command>: found in Search, chosen with Return, photographed as it opens and at rest
  find_it "$2"; burst "$1" key 36; sleep 1.5; shot "$1"
}

# 1. A first launch: setup, the start screen, the folded sidebar, New chat, and what is typed, in light and in dark.
dark false
open_app "$RUNNER_TEMP/look-first" first; sleep 6; press front; sleep 1; shot setup-light
skip; shot start-light
press key 42 cmd; sleep 1.2; shot folded-light
press click 46 66; sleep 1.2                                        # the button under the lights
press key 45 cmd; sleep 2; shot newchat-light
press type "$typed"; sleep 1.5; shot typed-new; said new; clear_box
find_it "$typed"; shot typed-search; said search; clear_box; esc; esc
burst settings-light key 43 cmd; sleep 1.5; shot settings-light
press click 128 150; sleep 0.5; press type "$typed"; sleep 1.5; shot typed-settings; said settings; clear_box
press click 90 423; sleep 2; shot instructions-light; ax click AXTextArea ""; sleep 0.8
press type "$typed"; sleep 1.5; shot typed-instructions; said instructions; clear_box; esc
size 960 640
press key 45 cmd; sleep 2; shot small-newchat-light
press key 42 cmd; sleep 1.2; shot small-folded-light; press click 46 66; sleep 1.2
press key 43 cmd; sleep 2; shot small-settings-light; ax find - "About"
wheel 90 400 -5 14; sleep 1; shot small-settings-end; ax find - "About"
ax click - "About"; sleep 1.5; shot small-about-light; esc
dark true; press key 45 cmd; sleep 1.5; shot small-newchat-dark; press key 42 cmd; sleep 1.2; shot small-folded-dark; press click 46 66; sleep 1.2
press key 43 cmd; sleep 2; shot small-settings-dark; esc
size 1440 900; press key 45 cmd; sleep 1.5; shot newchat-dark; press key 43 cmd; sleep 2; shot settings-dark; esc
close_app; dark false

# 2. A chat with the scripted agent, made by the smoke run, opened again as a person would; its folder a repository with a change in it.
bash .github/scripts/run-smoke.sh "$app" chat > "$out/smoke.log" 2>&1; echo "smoke: $?"; tail -3 "$out/smoke.log"
data="$(ls -dt "$RUNNER_TEMP"/*smoke*chat* 2>/dev/null | while read -r one; do [ -d "$one/profiles" ] && echo "$one" && break; done)"
folder="$(ls -dt "$RUNNER_TEMP"/auracode\ smoke\ chat.* 2>/dev/null | head -1)"
echo "the smoke's data: $data, its folder: $folder"
if [ -d "$folder" ]; then (
  cd "$folder" && git init -q -b main && git config user.name Someone && git config user.email someone@example.com
  printf '# Tides\n\nWhen the water is high, by harbor.\n' > README.md; mkdir -p src
  printf 'export function tides(harbor) {\n  return fetch(`/tides/${harbor}`);\n}\n' > src/tides.js
  git add README.md src/tides.js && git commit -q -m "Tides by harbor"
  printf 'export function tides(harbor, day) {\n  return fetch(`/tides/${harbor}?day=${day}`);\n}\n' > src/tides.js
  printf 'export const harbors = ["Aberdeen", "Brest"];\n' > src/harbors.js; git status --short
); fi
if [ -n "$data" ]; then
  open_app "$data" chat; sleep 7; press front; sleep 1; skip
  press key 18 cmd; sleep 3; shot chat-light                       # the first chat in the sidebar
  press click 760 840; sleep 0.5; press type "$typed"; sleep 1.5; shot typed-chat; said chat; clear_box
  opens git-light "Git workspace"; esc; esc
  opens history-light "Conversation history"; esc; esc
  press key 18 cmd; sleep 1; burst project-light click 525 28; sleep 1.5; shot project-light
  press key 45 cmd; sleep 2; shot newchat-project-light
  dark true; press key 18 cmd; sleep 2; shot chat-dark
  opens git-dark "Git workspace"; esc; esc
  opens history-dark "Conversation history"; esc; esc
  press key 18 cmd; sleep 1; burst project-dark click 525 28; sleep 1.5; shot project-dark
  press key 45 cmd; sleep 2; shot newchat-project-dark
  size 960 640; press key 18 cmd; sleep 2; shot small-chat-dark
  opens small-git-dark "Git workspace"; esc; esc
  opens small-history-dark "Conversation history"; esc; esc
  dark false; press key 18 cmd; sleep 2; shot small-chat-light
  opens small-git-light "Git workspace"; esc; esc
  opens small-history-light "Conversation history"; esc; esc
  press key 45 cmd; sleep 2; shot small-newchat-project-light
  opens small-project-settings-light "Project settings"; esc; esc
  size 1440 900; press key 18 cmd; sleep 2
  opens variables-light "Project variables and secrets"; esc; esc
  opens project-settings-light "Project settings"; esc; esc
  close_app
fi
ls "$out" | head -80
exit 0
