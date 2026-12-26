#!/bin/bash
# Throwaway: the website in the real Safari of this Mac and in iPhone simulators.
#   WHAT="mac phone" PHONES="iPhone 17 Pro Max|iPhone 17e" bash run.sh <site> <tests>
# Safari draws on a Mac of four cores or more only: with fewer its page process draws by itself, which its sandbox forbids.
set -u
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
kit="$(cd "$(dirname "$0")" && pwd)"; site="$1"; tests="$2"
out="$RUNNER_TEMP/look"; tools="$RUNNER_TEMP/tools"; mkdir -p "$out" "$tools"
{ sw_vers; echo "Safari $(defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString) $(defaults read /Applications/Safari.app/Contents/Info CFBundleVersion)"; node --version; uname -m; echo "$(sysctl -n hw.physicalcpu) cores"
  within 40 system_profiler SPDisplaysDataType | grep -E "Resolution|UI Looks|Chipset|Metal"; xcodebuild -version; xcrun simctl list runtimes; } 2>&1 | tee "$out/mac.txt"
for one in press wheel burst mode; do swiftc -O "$kit/$one.swift" -o "$tools/$one" > "$out/$one.txt" 2>&1 & done
( curl -fsSL --retry 3 -o "$tools/axe.tar.gz" "https://github.com/cameroncooke/AXe/releases/download/v2.0.4/AXe-macOS-v2.0.4-universal.tar.gz" \
  && echo "3178ec66d9ff46455fec737debad719c41cab16edb1435b2c721e07760a208c3  $tools/axe.tar.gz" | shasum -a 256 -c - && mkdir -p "$tools/axe" && tar -xzf "$tools/axe.tar.gz" -C "$tools/axe" ) > "$out/axe.txt" 2>&1 &
wait
axe="$(find "$tools/axe" -name axe -type f -perm -u+x | head -1)"; echo "axe: ${axe:-none}"
walk() { within "$1" node "$kit/walk.mjs" --site "$site" --tests "$tests" --out "$out" --tools "$tools" "${@:2}"; }
# Whether this Mac asks for less motion: GitHub's do, until they are told otherwise.
still() { sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" reduceMotion -bool "$1"; sudo -n chown "$USER" "$HOME/Library/Preferences/com.apple.universalaccess.plist"; killall Safari cfprefsd 2> /dev/null; sleep 3; }
if [[ " $WHAT " == *" blank "* ]]; then sudo -n safaridriver --enable; within 420 node "$kit/blank.mjs" "$site" "$out" "$tools"; fi
if [[ " $WHAT " == *" mac "* ]]; then
  "$tools/mode" 1920 | tee "$out/screen.txt"; sleep 2
  again() { killall Safari; sleep 2; }
  still false; walk 520 --host mac --name mac-1440 --size 1440x960 --parts opening,strip,look,press,scroll,ghost,pages
  again; walk 180 --host mac --name mac-1142 --size 1142x1000 --parts strip,look
  again; walk 180 --host mac --name mac-1920 --size 1920x1050 --parts strip,look
  again; walk 180 --host mac --name mac-600 --size 600x900 --parts strip,look
  still true; walk 180 --host mac --name mac-still --size 1440x960 --parts still
  killall Safari
fi
if [[ " $WHAT " == *" phone "* ]]; then
  pick() { xcrun simctl list runtimes -j | TYPE="$1" node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&(!process.env.IOS||r.version.startsWith(process.env.IOS))&&(r.supportedDeviceTypes??[]).some((t)=>t.identifier===process.env.TYPE));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})'; }
  # A simulator that has just started keeps the whole Mac busy for minutes.
  calm() { local s=$SECONDS load=99; while (( SECONDS - s < 300 )); do load="$(sysctl -n vm.loadavg | awk '{ print $2 }')"; [ "$(echo "$load < 4" | bc)" = 1 ] && break; sleep 5; done; echo "calm after $((SECONDS - s)) s, load $load"; }
  IFS='|' read -ra phones <<< "$PHONES"
  for phone in "${phones[@]}"; do
    type="$(xcrun simctl list devicetypes -j | PHONE="$phone" node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name===process.env.PHONE)?.identifier??""))')"
    runtime="$(pick "$type")"; echo "== $phone: ${type:-no such phone} with ${runtime:-no runtime}"
    udid="$(within 60 xcrun simctl create "Walk $phone" "$type" "$runtime")" || { echo "no $phone"; xcrun simctl list devicetypes | grep iPhone | tail -12; continue; }
    name="$(echo "$phone" | tr 'A-Z ' 'a-z-')"
    s=$SECONDS; within 300 xcrun simctl bootstatus "$udid" -b > "$out/$name-boot.txt" 2>&1; echo "booted in $((SECONDS - s)) s"
    open -a Simulator --args -CurrentDeviceUDID "$udid"; sleep 8; calm
    walk "${PHONE_SECONDS:-780}" --host simulator --name "$name" --udid "$udid" --axe "$axe" --parts "${PHONE_PARTS:-strip,opening,look,press,scroll,ghost,pages}"
    tail -1 "$out/$name/report.txt" | grep -q "to look at" || within 40 xcrun simctl io "$udid" screenshot "$out/$name-stuck.png"
    if [ "${LYING:-}" = "$phone" ]; then walk 420 --host simulator --name "$name-lying" --udid "$udid" --axe "$axe" --turn 124 --parts strip,look; within 30 "$tools/press" "$(pgrep -x Simulator | head -1)" key 123 cmd; sleep 2; fi
    if [ "${STILL:-}" = "$phone" ]; then
      within 30 xcrun simctl spawn "$udid" defaults write com.apple.Accessibility ReduceMotionEnabled -int 1; within 30 xcrun simctl terminate "$udid" com.apple.mobilesafari; sleep 2
      walk 240 --host simulator --name "$name-still" --udid "$udid" --parts still
    fi
    within 60 xcrun simctl shutdown "$udid"
  done
fi
ls -R "$out" | wc -l
