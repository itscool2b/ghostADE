#!/bin/bash
# Throwaway: the disk image laid out by Tauri's own script on GitHub's Mac, three times, and looked at in light and in dark.
set -u
kit="$1"; from="$2"; out="$3"; mkdir -p "$out"; work="$RUNNER_TEMP/work"; mkdir -p "$work/bundle/macos" "$work/bundle/dmg" "$work/bundle/share/create-dmg/support"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
{ sw_vers; uname -m; env | grep "^CI="; system_profiler SPDisplaysDataType | grep -E "Resolution|UI Looks"; } | tee "$out/mac.txt"
old="$(find "$from" -name '*.dmg' | head -1)"; hdiutil attach -nobrowse -readonly -mountpoint "$work/old" "$old" > /dev/null && cp -R "$work/old/Ghost.app" "$work/bundle/macos/" && hdiutil detach "$work/old" > /dev/null
cp "$kit/bundle_dmg.sh" "$work/bundle/dmg/" && chmod 777 "$work/bundle/dmg/bundle_dmg.sh"; cp "$kit/template.applescript" "$work/bundle/share/create-dmg/support/"
cd "$work/bundle/macos"
for turn in 1 2 3; do
  s=$SECONDS; rm -f Ghost.dmg
  within 300 ../dmg/bundle_dmg.sh --volname Ghost --icon Ghost.app 180 170 --app-drop-link 480 170 --window-size 660 400 --hide-extension Ghost.app --background "$kit/disk-image.png" --volicon "$kit/icon.icns" Ghost.dmg Ghost.app > "$out/make-$turn.txt" 2>&1
  echo "made $turn: exit $? in $((SECONDS - s)) s, $(ls -la Ghost.dmg 2>&1 | awk '{print $5}') bytes" | tee -a "$out/mac.txt"
done
look() { within 30 screencapture -x "$out/$1.png"; }
within 60 open Ghost.dmg; sleep 10; look light; ls -la /Volumes/Ghost /Volumes/Ghost/.background | tee -a "$out/mac.txt"
within 30 osascript -e 'tell application "Finder" to get bounds of front window' 2>&1 | tee -a "$out/mac.txt"
within 60 hdiutil detach /Volumes/Ghost
within 60 osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true' 2>&1 | tee -a "$out/mac.txt"; sleep 5
within 60 open Ghost.dmg; sleep 8; look dark
within 60 hdiutil detach /Volumes/Ghost
exit 0
