#!/bin/bash
# Throwaway: the released Ghost on GitHub's Mac, used by two people (one on the default look, one in Void), then the new one put
# in its place as the app's own updater does, and what each of them sees next.
#   bash update-mac.sh <out> <old bundles> <new bundles>
set -u
out="$1"; old="$2"; new="$3"; mkdir -p "$out"
kit="$(cd "$(dirname "$0")" && pwd)"; tools="$RUNNER_TEMP/tools"; mkdir -p "$tools"; pid=1
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
for one in press film ax; do swiftc -O "$kit/$one.swift" -o "$tools/$one" > "$out/$one.txt" 2>&1 & done; wait
press() { within 20 "$tools/press" "$pid" "$@"; }
film() { within 120 "$tools/film" "$pid" "$out/$1" "${@:2}"; }
ax() { within 30 "$tools/ax" "$pid" "$@"; }
click() { for _ in 1 2 3 4 5 6; do if ax click "$1" "$2" | tail -1 | grep -q "pressed at"; then echo "   pressed $2"; sleep "${3:-1.6}"; return 0; fi; sleep 1; done; echo "   nothing called $2"; ax find AXButton "" | head -24; return 1; }
esc() { press key 53; sleep "${1:-1}"; }
{ sw_vers
  for one in reduceMotion reduceTransparency; do sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" "$one" -bool false; done
  sudo -n chown "$USER" "$HOME/Library/Preferences/com.apple.universalaccess.plist"; killall cfprefsd; sleep 2
  within 20 "$tools/press" 1 glass-on; } 2>&1 | tee "$out/update.txt"
exec > >(tee -a "$out/update.txt") 2>&1
put() { local dmg volume; dmg="$(find "$1" -name '*.dmg' | head -1)"; within 120 hdiutil attach -nobrowse "$dmg" > /dev/null; volume="$(ls -d /Volumes/*host* | head -1)"; rm -rf /Applications/Ghost.app; within 120 cp -R "$volume/Ghost.app" /Applications/; within 60 hdiutil detach "$volume" > /dev/null; app="$(find /Applications/Ghost.app/Contents/MacOS -type f -perm -u+x | head -1)"; echo "in Applications: $(defaults read /Applications/Ghost.app/Contents/Info CFBundleShortVersionString)"; }
open_app() { GHOST_DATA_DIR="$1" "$app" > "$out/$2.log" 2>&1 & pid=$!; }
quit() { press key 12 cmd; sleep 3; kill "$pid" 2> /dev/null; sleep 1; }
saved() { find "$1" -name onboarding.json | head -1 | xargs cat | tr -s ' \n' ' ' | cut -c1-700; echo; }
put "$old"
for who in default void; do
  echo "== $who, the released Ghost"; data="$RUNNER_TEMP/$who-data"
  open_app "$data" "old-$who"; sleep 9; press front; film "old-$who-0-first" 1 50 none; esc 2
  for step in "Get started" Continue Continue "Open Ghost"; do click AXButton "$step" 2.2; done; sleep 1; esc 1
  if [ $who = void ]; then press key 43 cmd; sleep 2; click AXButton Appearance 1.5; click - Void 2; film "old-$who-1-chosen" 1 50 none; esc 1.5; fi
  film "old-$who-2-at-work" 1 50 none; quit; saved "$data"
done
put "$new"
for who in default void; do
  echo "== $who, after the update"; data="$RUNNER_TEMP/$who-data"
  open_app "$data" "new-$who"; film "new-$who-0-start" 40 60 none; press front; sleep 4; film "new-$who-1-card" 1 50 none; ax find AXButton "" | head -30
  if [ $who = void ]; then click AXButton "Use the new look" 2.5; film "new-$who-2-new-look" 1 50 none; click AXButton "Put Void back" 2.5; film "new-$who-3-void-again" 1 50 none; esc 2
  else click AXButton "Put Gruvbox" 2.5; film "new-$who-2-put-back" 1 50 none; click AXButton "Use the new look" 2.5; film "new-$who-3-new-again" 1 50 none; click AXButton "Take the new tour" 3.5; film "new-$who-4-tour" 1 50 none; esc 1.5; esc 1.5; fi
  film "new-$who-5-at-work" 1 50 none; quit; saved "$data"
done
echo "== the next start"; open_app "$RUNNER_TEMP/default-data" new-default-again; sleep 6; press front; sleep 1; film new-default-6-next-start 1 50 none; quit
grep -h -i "error\|panic\|warn" "$out"/new-*.log | sort | uniq -c | head -20
ls "$out" | wc -l
exit 0
