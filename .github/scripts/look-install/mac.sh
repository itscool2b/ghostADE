#!/bin/bash
# Throwaway: the disk image opened in Finder, the app put into Applications and opened, on GitHub's Mac.
set -u
out="$1"; from="$2"; mkdir -p "$out"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
dmg="$(find "$from" -name '*.dmg' | head -1)"
{ sw_vers; ls -la "$dmg"; } | tee "$out/mac.txt"
within 60 open "$dmg"; sleep 12; within 30 screencapture -x "$out/dmg-screen.png"
volume="$(ls -d /Volumes/*host* | head -1)"; { echo "the disk: $volume"; ls -la "$volume"; } | tee -a "$out/mac.txt"
within 120 cp -R "$volume/Ghost.app" /Applications/ && echo "in Applications" | tee -a "$out/mac.txt"
{ plutil -p /Applications/Ghost.app/Contents/Info.plist; codesign -dv --verbose=2 /Applications/Ghost.app; codesign --verify --deep --strict /Applications/Ghost.app && echo "its signature holds"; } 2>&1 | tee -a "$out/mac.txt"
cp /Applications/Ghost.app/Contents/Resources/*.icns "$out/" && within 60 sips -s format png "$out"/*.icns --out "$out/icon.png" > /dev/null
within 60 open /Applications/Ghost.app
for at in 5 8 12; do sleep $at; within 30 screencapture -x "$out/app-$at.png"; done
pgrep -lf Ghost.app | tee -a "$out/mac.txt"
within 60 open /Applications; sleep 4; within 30 screencapture -x "$out/applications.png"
pkill -f Ghost.app; sleep 2; within 60 hdiutil detach "$volume" | tee -a "$out/mac.txt"
exit 0
