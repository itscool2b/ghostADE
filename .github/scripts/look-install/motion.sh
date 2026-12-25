#!/bin/bash
# Throwaway: the app's motion in its real window on GitHub's Mac, filmed picture by picture.
# GitHub's Macs ask for less motion and for no glass; both are turned off first, or nothing would move.
set -u
out="$1"; from="$2"; mkdir -p "$out"
kit="$(cd "$(dirname "$0")" && pwd)"; tools="$RUNNER_TEMP/tools"; mkdir -p "$tools"; pid=1
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
for one in press film ax; do swiftc -O "$kit/$one.swift" -o "$tools/$one" > "$out/$one.txt" 2>&1 & done; wait
press() { within 20 "$tools/press" "$pid" "$@"; }
film() { within 120 "$tools/film" "$pid" "$out/$1" "${@:2}"; }                    # film <name> <count> <gap> <what>
ax() { within 30 "$tools/ax" "$pid" "$@"; }
at() { ax find "$1" "$2" | grep " window " | head -1 | awk '{ print $(NF-5) + $(NF-3) / 2, $(NF-4) + $(NF-2) / 2 }'; }
press_on() { # press_on <name> <count> <gap> <role> <what it is called>: filmed from the press on
  local where; where="$(at "$4" "$5")"
  if [ -z "$where" ]; then echo "$1: nothing called $5"; ax find "$4" "" | head -30; film "$1-missing" 1 50 none; return 1; fi
  # shellcheck disable=SC2086
  film "$1" "$2" "$3" click $where
}
esc() { press key 53; sleep "${1:-1}"; }
dark() { osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $1" || echo "could not turn dark $1"; }
{ sw_vers; echo "$(sysctl -n hw.physicalcpu) cores"; "$tools/film" 1 motion
  for one in reduceMotion reduceTransparency; do sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" "$one" -bool false; done
  sudo -n chown "$USER" "$HOME/Library/Preferences/com.apple.universalaccess.plist"; killall cfprefsd; sleep 2
  within 20 "$tools/press" 1 glass-on; "$tools/film" 1 motion; } 2>&1 | tee "$out/mac.txt"
dark false; sleep 2
dmg="$(find "$from" -name '*.dmg' | head -1)"; within 120 hdiutil attach -nobrowse "$dmg" > /dev/null
volume="$(ls -d /Volumes/*host* | head -1)"; within 120 cp -R "$volume/Ghost.app" /Applications/; within 60 hdiutil detach "$volume" > /dev/null
app="$(find /Applications/Ghost.app/Contents/MacOS -type f -perm -u+x | head -1)"; echo "the app: $app"
open_app() { GHOST_DATA_DIR="$1" "$app" > "$out/$2.log" 2>&1 & pid=$!; }

# 1. A first launch: setup's ghost draws itself, the steps, the ghost goes home and offers the tour.
open_app "$RUNNER_TEMP/film-first" app
film 01-first-launch 84 60 none; press front; sleep 2
press_on 02-setup-agents 60 45 AXButton "Get started"; sleep 3
press_on 03-setup-project 40 45 AXButton "Continue"; sleep 2
press_on 04-setup-extras 40 45 AXButton "Continue"; sleep 2
press_on 05-setup-leaves 96 50 AXButton "Open Ghost"; sleep 3

# 2. The tour, taken from its offer: the flight to each stop and the stop at rest.
film 06-offer 1 50 none
press_on 07-tour-begins 60 45 AXButton "Take the tour" || ax find AXButton "" | head -30; sleep 2
for stop in $(seq -w 1 9); do film "08-tour-stop-$stop" 30 50 key 36; sleep 1.6; film "08-tour-stop-$stop-rest" 1 50 none; done
esc 1.5; esc 1.5

# 3. The start screen and New chat, there and back.
film 09-to-new-chat 40 30 key 45 cmd; sleep 1.5
film 10-palette 20 30 key 40 cmd; sleep 1; esc
film 11-palette-goes 12 30 key 53; sleep 1
film 12-sidebar-folds 24 25 key 42 cmd; sleep 1; film 13-sidebar-back 24 25 key 42 cmd; sleep 1

# 4. Settings, and the change of look.
film 14-settings 24 35 key 43 cmd; sleep 1.5
press_on 15-appearance 20 35 AXButton Appearance; sleep 1.5
press_on 16-to-dark 44 30 AXRadioButton Dark || press_on 16-to-dark 44 30 - Dark; sleep 1.5
press_on 17-to-light 44 30 AXRadioButton Light || press_on 17-to-light 44 30 - Light; sleep 1.5
press_on 18-to-system 20 40 AXRadioButton System || press_on 18-to-system 20 40 - System; sleep 1.5
( sleep 0.7; dark true ) & film 19-system-goes-dark 60 50 none; wait $! 2> /dev/null; sleep 1.5
( sleep 0.7; dark false ) & film 20-system-goes-light 60 50 none; sleep 1.5
# The turn to light again and again, close to each other: only the sidebar, which had a grey frame in it.
for turn in 1 2 3 4; do
  dark true; sleep 1.6
  ( sleep 0.5; dark false ) & FILM_BAND="0,0,250,420" film "20-light-$turn" 90 9 none; sleep 1.4
done
film 21-settings-leave 24 35 key 53; sleep 1.5

# 5. The start screen's ghost for a while: it floats, looks about and twirls.
film 22-dashboard 24 35 click 90 109; sleep 1.5; esc
press key 12 cmd; sleep 3; kill "$pid" 2> /dev/null
open_app "$RUNNER_TEMP/film-first" app-again
film 23-start-again 60 20 none; film 23-start-rests 110 90 none; press front

# 6. A chat with the scripted agent, as the check drives it: words arriving, steps, questions.
press key 12 cmd; sleep 3; kill "$pid" 2> /dev/null; sleep 1
mkdir -p "$RUNNER_TEMP/film-chat-folder"
GHOST_SMOKE=chat GHOST_SMOKE_EXIT=1 GHOST_SMOKE_FOLDER="$RUNNER_TEMP/film-chat-folder" GHOST_DATA_DIR="$RUNNER_TEMP/film-chat" "$app" > "$out/chat.log" 2>&1 & pid=$!
film 24-chat-a 110 60 none; film 25-chat-b 110 60 none; film 26-chat-c 110 60 none
for _ in $(seq 60); do kill -0 "$pid" 2> /dev/null || break; sleep 1; done; kill "$pid" 2> /dev/null
grep -o 'GHOST_SMOKE_RESULT.\{0,160\}' "$out/chat.log"

# 7. The app's icon as this system draws it: at every size, in the Finder's icons and in its list.
swiftc -O "$kit/draw.swift" -o "$tools/draw" > "$out/draw.txt" 2>&1
{ plutil -p /Applications/Ghost.app/Contents/Info.plist | grep -i icon; ls -la /Applications/Ghost.app/Contents/Resources | grep -v dictation; } 2>&1 | tee "$out/icon.txt"
within 60 "$tools/draw" /Applications/Ghost.app "$out" icon; sleep 2; within 60 "$tools/draw" /Applications/Ghost.app "$out" icon
within 60 open -R /Applications/Ghost.app; sleep 5; within 30 screencapture -x "$out/icon-finder.png"
osascript -e 'tell application "Finder" to set current view of front window to list view' 2>&1 | tail -1; sleep 3; within 30 screencapture -x "$out/icon-finder-list.png"
ls "$out" | wc -l
exit 0
