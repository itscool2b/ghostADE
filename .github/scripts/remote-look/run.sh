#!/bin/bash
# Throwaway: the remote page in iPhone simulators.  PHONES="iPhone 17e|..." IOS=27.2 bash run.sh <checkout>
set -u
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
kit="$(cd "$(dirname "$0")" && pwd)"; web="$1/apps/web"; out="$RUNNER_TEMP/look"; tools="$RUNNER_TEMP/tools"; mkdir -p "$out" "$tools"
( curl -fsSL --retry 3 -o "$tools/axe.tar.gz" "https://github.com/cameroncooke/AXe/releases/download/v2.0.4/AXe-macOS-v2.0.4-universal.tar.gz" \
  && echo "3178ec66d9ff46455fec737debad719c41cab16edb1435b2c721e07760a208c3  $tools/axe.tar.gz" | shasum -a 256 -c - && mkdir -p "$tools/axe" && tar -xzf "$tools/axe.tar.gz" -C "$tools/axe" ) > "$out/axe.txt" 2>&1
axe="$(find "$tools/axe" -name axe -type f -perm -u+x | head -1)"; echo "axe: ${axe:-none}"
(cd "$web" && node "$(node -p 'require("path").join(require("path").dirname(require.resolve("vite/package.json")),"bin/vite.js")')" --host 127.0.0.1 --port 1493 --strictPort > "$out/server.txt" 2>&1) &
for _ in $(seq 90); do curl -s -m 20 -o /dev/null "http://127.0.0.1:1493/remote?fixture" && break; sleep 1; done; echo "the server answers"
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
pick() { xcrun simctl list runtimes -j | TYPE="$1" node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const all=JSON.parse(s).runtimes.filter((r)=>r.isAvailable&&r.platform==="iOS"&&(!process.env.IOS||r.version.startsWith(process.env.IOS))&&(r.supportedDeviceTypes??[]).some((t)=>t.identifier===process.env.TYPE));all.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));console.log(all[0]?.identifier??"")})'; }
calm() { local s=$SECONDS load=99; while (( SECONDS - s < 300 )); do load="$(sysctl -n vm.loadavg | awk '{ print $2 }')"; [ "$(echo "$load < 4" | bc)" = 1 ] && break; sleep 5; done; echo "calm after $((SECONDS - s)) s, load $load"; }
IFS='|' read -ra phones <<< "$PHONES"
for phone in "${phones[@]}"; do
  type="$(xcrun simctl list devicetypes -j | PHONE="$phone" node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>console.log(JSON.parse(s).devicetypes.find((t)=>t.name===process.env.PHONE)?.identifier??""))')"
  runtime="$(pick "$type")"; echo "== $phone: ${type:-no such phone} with ${runtime:-no runtime}"
  udid="$(within 60 xcrun simctl create "Remote $phone" "$type" "$runtime")" || { echo "no $phone"; continue; }
  within 300 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1; open -a Simulator --args -CurrentDeviceUDID "$udid"; sleep 8; calm
  within 1000 node "$kit/phone.mjs" "$udid" "$axe" "$out/$(echo "$phone" | tr 'A-Z ' 'a-z-')" 1493
  within 60 xcrun simctl shutdown "$udid"
done
ls -R "$out" | wc -l
