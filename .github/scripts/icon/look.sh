#!/bin/bash
# Throwaway: Ghost for iPhone itself, built and installed, and its icon on the home screen.
set -u
out="$RUNNER_TEMP/look"; work="$RUNNER_TEMP/work"; mkdir -p "$out" "$work"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
sw_vers; xcodebuild -version
.github/scripts/fetch-xcodegen.sh; export PATH="$RUNNER_TEMP/xcodegen/xcodegen/bin:$PATH"
apps/ios/scripts/project.sh || exit 1
grep -n "AppIcon" apps/ios/Ghost.xcodeproj/project.pbxproj | tee "$out/project.txt"
xcodebuild build -project apps/ios/Ghost.xcodeproj -scheme Ghost -destination 'generic/platform=iOS Simulator' -derivedDataPath "$work/dd" CODE_SIGNING_ALLOWED=YES > "$out/build.log" 2>&1; echo "built: $?"; grep -E "error:|warning:.*[Ii]con|BUILD" "$out/build.log" | tail -8
app="$(find "$work/dd/Build/Products" -maxdepth 2 -name 'Ghost.app' | head -1)"; echo "app: $app"
plutil -p "$app/Info.plist" | grep -A 14 CFBundleIcons; ls "$app" | grep -i -E "icon|Assets"
xcrun assetutil --info "$app/Assets.car" 2>/dev/null | grep -E '"(AssetType|Name|Appearance|RenditionName)"' | sort | uniq -c | head -40
type="$(xcrun simctl list devicetypes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name==="iPhone 17")?.identifier??""))')"
runtime="$(xcrun simctl list runtimes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&r.supportedDeviceTypes.some((t)=>t.identifier==="'"$type"'"));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})')"
echo "$type with $runtime"; udid="$(within 60 xcrun simctl create "Icon" "$type" "$runtime")"
curl -fsSL --retry 3 -o "$work/axe.tar.gz" "https://github.com/cameroncooke/AXe/releases/download/v2.0.4/AXe-macOS-v2.0.4-universal.tar.gz" && echo "3178ec66d9ff46455fec737debad719c41cab16edb1435b2c721e07760a208c3  $work/axe.tar.gz" | shasum -a 256 -c - && mkdir -p "$work/axe" && tar -xzf "$work/axe.tar.gz" -C "$work/axe"
axe="$(find "$work/axe" -name axe -type f -perm -u+x | head -1)"
within 400 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1; sleep 10
within 180 xcrun simctl install "$udid" "$app"; sleep 20
home() { within 60 "$axe" button home --udid "$udid" 2>&1 | tail -1; sleep 4; }
shot() { within 60 xcrun simctl io "$udid" screenshot --type=png "$out/$1.png" > /dev/null 2>&1; }
swipe() { within 60 "$axe" swipe --start-x 350 --start-y 400 --end-x 40 --end-y 400 --udid "$udid" 2>&1 | tail -1; sleep 4; }
home; for look in light dark; do within 60 xcrun simctl ui "$udid" appearance "$look"; sleep 5; home; shot "$look-page1"; swipe; shot "$look-page2"; done
within 60 xcrun simctl ui "$udid" appearance light; sleep 3; home; swipe
within 60 "$axe" touch -x 200 -y 640 --down --up --delay 2 --udid "$udid" 2>&1 | tail -1; sleep 3
within 60 "$axe" tap --label Edit --udid "$udid" 2>&1 | tail -1; sleep 3; within 60 "$axe" tap --label Customize --udid "$udid" 2>&1 | tail -1; sleep 4
for style in Dark Clear; do within 60 "$axe" tap --label "$style" --udid "$udid" 2>&1 | tail -1; sleep 4; shot "style-$style"; done
within 90 xcrun simctl launch "$udid" dev.onghost.mobile; sleep 12; shot app
ls "$out"
