#!/bin/bash
# Throwaway: how this system draws the app's icon, from the old file and from a layered one.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; work="$RUNNER_TEMP/work"; mkdir -p "$out" "$work"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
sw_vers; xcodebuild -version; xcrun actool --version --output-format=human-readable-text
echo "== the Mac"
xcrun swiftc -O "$kit/draw.swift" -o "$work/draw" || exit 1
compile() { # <icon folder> <out> <platform> <least> <device...>
  local icon="$1" into="$2" platform="$3" least="$4"; shift 4; mkdir -p "$into"
  local devices=(); for one in "$@"; do devices+=(--target-device "$one"); done
  xcrun actool "$icon" --compile "$into" --output-format human-readable-text --notices --warnings --errors --output-partial-info-plist "$into/partial.plist" --app-icon "$(basename "$icon" | sed 's/\..*//')" --include-all-app-icons --enable-on-demand-resources NO --development-region en "${devices[@]}" --minimum-deployment-target "$least" --platform "$platform"
}
apps="/Applications"
app() { # <name> <layered icon or nothing>
  local name="$1" icon="${2:-}" to="$apps/Ghost $1.app"
  rm -rf "$to"; mkdir -p "$to/Contents/MacOS" "$to/Contents/Resources"
  cp "$kit/icon.icns" "$to/Contents/Resources/icon.icns"
  local iconName=""
  if [ -n "$icon" ]; then compile "$icon" "$work/$name" macosx 26.0 mac; cp "$work/$name/Assets.car" "$to/Contents/Resources/Assets.car"; iconName="<key>CFBundleIconName</key><string>$(basename "$icon" .icon)</string>"; fi
  printf '#!/bin/bash\nsleep 600\n' > "$to/Contents/MacOS/run"; chmod +x "$to/Contents/MacOS/run"
  cat > "$to/Contents/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.onghost.icon.$(echo "$name" | tr 'A-Z ' 'a-z-')</string><key>CFBundleName</key><string>Ghost $name</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleIconFile</key><string>icon.icns</string>$iconName<key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string></dict></plist>
XML
  codesign --force --sign - "$to" 2>&1 | tail -1
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$to"
  "$work/draw" "$to" "$out" "warm" > /dev/null; sleep 2; "$work/draw" "$to" "$out" "mac-$name"
}
app Before
for icon in "$kit"/mac/*.icon; do app "$(basename "$icon" .icon)" "$icon"; done
rm -f "$out"/warm-*
xcrun assetutil --info "$work/Flat/Assets.car" > "$out/assets-flat.json" 2>&1
for name in Before $(cd "$kit/mac" && ls | sed 's/\.icon$//'); do defaults write com.apple.dock persistent-apps -array-add "<dict><key>tile-data</key><dict><key>file-data</key><dict><key>_CFURLString</key><string>$apps/Ghost $name.app</string><key>_CFURLStringType</key><integer>0</integer></dict></dict></dict>"; done
defaults write com.apple.dock tilesize -int 96; killall Dock; sleep 6
osascript -e 'tell application "Finder" to activate' -e 'tell application "Finder" to open folder "Applications" of startup disk' 2>&1 | tail -1; sleep 6
screencapture -x "$out/mac-screen-light.png"
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true' 2>&1 | tail -1; sleep 6; screencapture -x "$out/mac-screen-dark.png"
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to false' 2>&1 | tail -1
for style in RegularDark ClearLight ClearDark TintedLight TintedDark; do
  defaults write -g AppleIconAppearanceTheme -string "$style"; killall Dock Finder; sleep 5
  osascript -e 'tell application "Finder" to activate' -e 'tell application "Finder" to open folder "Applications" of startup disk' 2>&1 | tail -1; sleep 6
  screencapture -x "$out/mac-style-$style.png"
done
defaults delete -g AppleIconAppearanceTheme
echo "== the iPhone"
arch="$(uname -m)"
phone() { # <name> <icon or catalogue> <its name>
  local name="$1" icon="$2" to="$work/phone-$1.app"; mkdir -p "$to"
  xcrun --sdk iphonesimulator swiftc -target "$arch-apple-ios17.0-simulator" -parse-as-library "$kit/phone.swift" -o "$to/run" || return 1
  xcrun actool "$icon" --compile "$to" --output-format human-readable-text --notices --warnings --errors --output-partial-info-plist "$work/phone-$name.plist" --app-icon AppIcon --enable-on-demand-resources NO --development-region en --target-device iphone --target-device ipad --minimum-deployment-target 17.0 --platform iphonesimulator
  cat > "$to/Info.plist" <<XML
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>dev.onghost.icon.phone.$(echo "$name" | tr 'A-Z' 'a-z')</string><key>CFBundleName</key><string>$name</string><key>CFBundleDisplayName</key><string>$name</string><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string><key>CFBundleShortVersionString</key><string>1</string><key>LSRequiresIPhoneOS</key><true/><key>UILaunchScreen</key><dict/><key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array></dict></plist>
XML
  /usr/libexec/PlistBuddy -c "Merge $work/phone-$name.plist" "$to/Info.plist"; codesign --force --sign - "$to" 2>&1 | tail -1
}
phone Before "$kit/phone/Assets.xcassets"; phone Flat "$kit/phone/AppIcon.icon"
cp "$work"/phone-*.plist "$out/"
type="$(xcrun simctl list devicetypes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name==="iPhone 17")?.identifier??""))')"
runtime="$(xcrun simctl list runtimes -j | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&r.supportedDeviceTypes.some((t)=>t.identifier==="'"$type"'"));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})')"
echo "$type with $runtime"; udid="$(within 60 xcrun simctl create "Icon" "$type" "$runtime")"
curl -fsSL --retry 3 -o "$work/axe.tar.gz" "https://github.com/cameroncooke/AXe/releases/download/v2.0.4/AXe-macOS-v2.0.4-universal.tar.gz" && echo "3178ec66d9ff46455fec737debad719c41cab16edb1435b2c721e07760a208c3  $work/axe.tar.gz" | shasum -a 256 -c - && mkdir -p "$work/axe" && tar -xzf "$work/axe.tar.gz" -C "$work/axe"
axe="$(find "$work/axe" -name axe -type f -perm -u+x | head -1)"
within 400 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1; open -a Simulator --args -CurrentDeviceUDID "$udid"; sleep 10
for name in Before Flat; do within 120 xcrun simctl install "$udid" "$work/phone-$name.app"; done; sleep 20
home() { within 60 "$axe" button home --udid "$udid" 2>&1 | tail -1; sleep 4; }
shot() { within 60 xcrun simctl io "$udid" screenshot --type=png "$out/phone-$1.png" > /dev/null 2>&1; }
home; shot first
for look in light dark; do
  within 60 xcrun simctl ui "$udid" appearance "$look"; sleep 5; home; shot "$look-page1"
  within 60 "$axe" swipe --start-x 350 --start-y 400 --end-x 40 --end-y 400 --udid "$udid" 2>&1 | tail -1; sleep 4; shot "$look-page2"
  within 60 "$axe" swipe --start-x 350 --start-y 400 --end-x 40 --end-y 400 --udid "$udid" 2>&1 | tail -1; sleep 4; shot "$look-page3"
done
echo "== the home screen's own styles"
within 60 xcrun simctl ui "$udid" appearance light; sleep 3; home
within 60 "$axe" touch -x 200 -y 640 --down --up --delay 2 --udid "$udid" 2>&1 | tail -1; sleep 3; shot edit
within 60 "$axe" tap --label Edit --udid "$udid" 2>&1 | tail -1; sleep 3; shot edit-menu
within 60 "$axe" tap --label Customize --udid "$udid" 2>&1 | tail -1; sleep 4; shot customize
within 60 "$axe" describe-ui --udid "$udid" > "$out/customize.json" 2>&1
for style in Dark Clear Tinted; do within 60 "$axe" tap --label "$style" --udid "$udid" 2>&1 | tail -1; sleep 4; shot "style-$style"; done
ls "$out" | wc -l
