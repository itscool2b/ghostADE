#!/bin/bash
# Throwaway: the app's own list and its own paste control, each in a tiny app, on this Mac's simulator.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; work="$RUNNER_TEMP/work"; mkdir -p "$out" "$work"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
if ! xcodebuild -version 2> /dev/null | grep -qE "Xcode (26|27)"; then export DEVELOPER_DIR="$(ls -d /Applications/Xcode_26*.app | sort -V | tail -1)/Contents/Developer"; fi
sw_vers -productVersion; xcodebuild -version | head -1
arch="$(uname -m)"
make() { # name, files
  local name="$1"; shift; mkdir -p "$work/$name.app"
  xcrun --sdk iphonesimulator swiftc -target "$arch-apple-ios26.1-simulator" -swift-version 6 -default-isolation MainActor -enable-upcoming-feature NonisolatedNonsendingByDefault -enable-upcoming-feature InferIsolatedConformances -parse-as-library "$@" -o "$work/$name.app/run" || return 1
  cat > "$work/$name.app/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.onghost.$name</string><key>CFBundleName</key><string>$name</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer></array></dict></plist>
XML
  codesign --force --sign - "$work/$name.app" 2>&1 | tail -1
}
make list "$kit/list.swift" "$kit/ChatList.swift"; list=$?
make paste "$kit/ownpaste.swift" "$kit/PasteControl.swift"; paste=$?
echo "BUILT list $list paste $paste"
[ "$list" = 0 ] || [ "$paste" = 0 ] || exit 1
type="$(xcrun simctl list devicetypes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name==="iPhone 17")?.identifier??""))')"
runtime="$(xcrun simctl list runtimes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&/iOS-[0-9]+(-[0-9]+)*$/.test(r.identifier)&&r.supportedDeviceTypes.some((t)=>t.identifier==="'"$type"'"));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})')"
echo "$type with $runtime"; udid="$(within 60 xcrun simctl create "Holds" "$type" "$runtime")"
within 700 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1; echo "booted $?"
start() { local try; for try in 1 2 3; do within 180 xcrun simctl install "$udid" "$work/$1.app" && return 0; sleep 10; done; return 1; }
if [ -n "${PASTE:-}" ] && [ "$paste" = 0 ] && start paste; then
  sleep 4; printf 'https://onghost.dev/pair' | xcrun simctl pbcopy "$udid"
  for turn in 1 2 3 4 5 6; do echo "== $turn"; within 60 xcrun simctl launch --console-pty "$udid" dev.onghost.paste 2>&1; done | tee "$out/paste.txt"
  for size in large accessibility-large accessibility-extra-extra-extra-large; do
    within 60 xcrun simctl ui "$udid" content_size "$size"
    SIMCTL_CHILD_STAYS=8 within 60 xcrun simctl launch --console-pty "$udid" dev.onghost.paste > "$out/paste-$size.txt" 2>&1 & sleep 6
    within 60 xcrun simctl io "$udid" screenshot --type=png "$out/paste-$size.png" > /dev/null 2>&1; wait; grep END "$out/paste-$size.txt"
  done
  within 60 xcrun simctl ui "$udid" content_size large
fi
if [ "$list" = 0 ] && start list; then
  # A case that hangs ends the app; the next launch goes on after it.
  walk() { # file, seconds
    local from=0 try; : > "$out/$1"
    for try in $(seq 1 24); do
      SIMCTL_CHILD_ONLY="${ONLY:-}" SIMCTL_CHILD_TIMES="${TIMES:-}" SIMCTL_CHILD_RAW="${RAW:-}" SIMCTL_CHILD_PART="${PART:-}" SIMCTL_CHILD_FROM="$from" within "$2" xcrun simctl launch --console-pty "$udid" dev.onghost.list > "$out/part.txt" 2>&1
      tee -a "$out/$1" < "$out/part.txt"
      grep -q '^HANG ' "$out/part.txt" || break
      from=$(( $(grep '^HANG ' "$out/part.txt" | tail -1 | cut -d' ' -f2) + 1 ))
    done
  }
  walk said.txt 1100
  if [ -n "${THEN:-}" ]; then echo "== then"; ONLY="$THEN"; TIMES="${THEN_TIMES:-1}"; walk said-then.txt 1100; fi
  xcrun simctl spawn "$udid" defaults write com.apple.Accessibility ReduceMotionEnabled -bool true
  [ -n "${NOCALM:-}" ] || walk said-calm.txt 500
fi
[ "$list" = 0 ] && [ "$paste" = 0 ] && grep -q '^DONE' "$out/said.txt"
