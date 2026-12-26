#!/bin/bash
# Throwaway: the paste control in many cold launches, as it was and as it would be.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; work="$RUNNER_TEMP/work-paste"; mkdir -p "$out" "$work/Paste.app"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
arch="$(uname -m)"
xcrun --sdk iphonesimulator swiftc -target "$arch-apple-ios26.1-simulator" -swift-version 5 -parse-as-library "$kit/paste.swift" -o "$work/Paste.app/run" || exit 1
cat > "$work/Paste.app/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.onghost.paste</string><key>CFBundleName</key><string>Paste</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer></array></dict></plist>
XML
codesign --force --sign - "$work/Paste.app" 2>&1 | tail -1
udid="$(xcrun simctl list devices booted | sed -n 's/.*(\([0-9A-F-]*\)) (Booted).*/\1/p' | head -1)"
within 120 xcrun simctl install "$udid" "$work/Paste.app"; sleep 4
printf 'https://onghost.dev/pair' | xcrun simctl pbcopy "$udid"
for way in old new; do for turn in 1 2 3 4 5 6 7 8; do echo "== $way $turn"; SIMCTL_CHILD_WAY=$way within 60 xcrun simctl launch --console-pty "$udid" dev.onghost.paste 2>&1; done; done | tee "$out/paste.txt"
for way in old new; do for size in large accessibility-large; do
  within 60 xcrun simctl ui "$udid" content_size "$size"
  SIMCTL_CHILD_WAY=$way SIMCTL_CHILD_STAYS=8 within 60 xcrun simctl launch --console-pty "$udid" dev.onghost.paste > "$out/paste-$way-$size.txt" 2>&1 & sleep 6
  within 60 xcrun simctl io "$udid" screenshot --type=png "$out/paste-$way-$size.png" > /dev/null 2>&1; wait
done; done
grep END "$out/paste.txt"
