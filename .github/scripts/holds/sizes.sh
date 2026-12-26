#!/bin/bash
# Throwaway: how wide the marks of a chat's lines are, at every text size.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; work="$RUNNER_TEMP/work"; mkdir -p "$out" "$work/sizes.app"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
if ! xcodebuild -version 2> /dev/null | grep -qE "Xcode (26|27)"; then export DEVELOPER_DIR="$(ls -d /Applications/Xcode_26*.app | sort -V | tail -1)/Contents/Developer"; fi
sw_vers -productVersion; xcodebuild -version | head -1
xcrun --sdk iphonesimulator swiftc -target "$(uname -m)-apple-ios26.1-simulator" -swift-version 5 -parse-as-library "$kit/sizes.swift" -o "$work/sizes.app/run" || exit 1
cat > "$work/sizes.app/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.onghost.sizes</string><key>CFBundleName</key><string>Sizes</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer></array></dict></plist>
XML
codesign --force --sign - "$work/sizes.app" 2>&1 | tail -1
type="$(xcrun simctl list devicetypes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name==="iPhone 17")?.identifier??""))')"
runtime="$(xcrun simctl list runtimes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&/iOS-[0-9]+(-[0-9]+)*$/.test(r.identifier)&&r.supportedDeviceTypes.some((t)=>t.identifier==="'"$type"'"));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})')"
echo "$type with $runtime"; udid="$(within 60 xcrun simctl create "Sizes" "$type" "$runtime")"
within 700 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1; echo "booted $?"
for try in 1 2 3; do within 180 xcrun simctl install "$udid" "$work/sizes.app" && break; sleep 10; done
within 90 xcrun simctl launch --console-pty "$udid" dev.onghost.sizes 2>&1 | tee "$out/sizes.txt"
grep -q '^DONE' "$out/sizes.txt"
