#!/bin/bash
# Throwaway: builds the tiny app of this folder, runs it in a simulator and keeps what it says.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; work="$RUNNER_TEMP/work"; mkdir -p "$out" "$work/Holds.app"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
if ! xcodebuild -version | grep -qE "Xcode (26|27)"; then ls -d /Applications/Xcode*.app; export DEVELOPER_DIR="$(ls -d /Applications/Xcode_26*.app | sort -V | tail -1)/Contents/Developer"; fi
sw_vers; xcodebuild -version
arch="$(uname -m)"
xcrun --sdk iphonesimulator swiftc -target "$arch-apple-ios26.1-simulator" -swift-version 5 -parse-as-library "$kit/${APP:-holds}.swift" -o "$work/Holds.app/run" || exit 1
cat > "$work/Holds.app/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.onghost.holds</string><key>CFBundleName</key><string>Holds</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer></array></dict></plist>
XML
codesign --force --sign - "$work/Holds.app" 2>&1 | tail -1
type="$(xcrun simctl list devicetypes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name==="iPhone 17")?.identifier??""))')"
runtime="$(xcrun simctl list runtimes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&/iOS-[0-9]+(-[0-9]+)*$/.test(r.identifier)&&r.supportedDeviceTypes.some((t)=>t.identifier==="'"$type"'"));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})')"
echo "$type with $runtime"; udid="$(within 60 xcrun simctl create "Holds" "$type" "$runtime")"
within 400 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1
if [ "${PASTE:-}" ]; then bash "$kit/paste.sh"; exit; fi
within 120 xcrun simctl install "$udid" "$work/Holds.app"; sleep 8
if [ "${FILM:-}" ]; then xcrun simctl io "$udid" recordVideo --codec h264 --force "$out/film.mp4" & film=$!; sleep 3; fi
SIMCTL_CHILD_ONLY="${ONLY:-}" within "${SECONDS_FOR_IT:-900}" xcrun simctl launch --console-pty "$udid" dev.onghost.holds 2>&1 | tee "$out/said.txt"
if [ "${FILM:-}" ]; then kill -INT $film; wait $film; fi
grep -q '^DONE' "$out/said.txt"
