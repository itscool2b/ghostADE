#!/bin/bash
# Throwaway: the chat that did not follow, in a real WKWebView of this Mac.
set -u
kit="$(cd "$(dirname "$0")" && pwd)"; out="$RUNNER_TEMP/look"; tools="$RUNNER_TEMP/tools"; mkdir -p "$out" "$tools"
within() { perl -e 'alarm shift; exec @ARGV' "$@"; }
{ sw_vers; echo "Safari $(defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString) $(defaults read /Applications/Safari.app/Contents/Info CFBundleVersion)"; uname -m; echo "$(sysctl -n hw.physicalcpu) cores"; } | tee "$out/mac.txt"
sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" reduceMotion -bool false
sudo -n defaults write "$HOME/Library/Preferences/com.apple.universalaccess" reduceTransparency -bool false
sudo -n chown "$USER" "$HOME/Library/Preferences/com.apple.universalaccess.plist"; killall cfprefsd 2> /dev/null
swiftc -O "$kit/host.swift" -o "$tools/host" 2>&1 | grep -E "error|warning: unre" | head -20
[ -x "$tools/host" ] || exit 1
( cd apps/desktop && node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 1450 --strictPort > "$out/vite.txt" 2>&1 & )
for i in $(seq 60); do curl -fs http://127.0.0.1:1450/ > /dev/null && break; sleep 1; done
# The first load bundles the page's parts: once without looking.
within 60 "$tools/host" "http://127.0.0.1:1450/?preview=settled&theme=light#rounds=0" "$kit/drive.js" "$out/first" 40 500; rm -f "$out"/first-*.jpg
IFS='|' read -ra cases <<< "${CASES:-plain=rounds=1&queue=off&pictures|whole=rounds=2|zero=rounds=1&queue=off&read=zero|near=rounds=1&queue=off&read=near|unread=rounds=1&queue=off&read=off|wheel=rounds=1&queue=off&read=wheel|jumps=rounds=1&queue=off&read=off&act=jumps&pictures|long=rounds=1&queue=off&read=off&act=jumps&preview=history&pictures|bare=rounds=0&act=bare&pictures}"
for one in "${cases[@]}"; do
  name="${one%%=*}"; mkdir -p "$out/$name"
    PICTURES="$(case "${one#*=}" in *pictures*) echo 1 ;; *) echo 0 ;; esac)" within 40 "$tools/host" "http://127.0.0.1:1450/?preview=$(from="${one#*preview=}"; [ "$from" = "$one" ] && echo settled || echo "${from%%&*}")&theme=light#${one#*=}" "$kit/drive.js" "$out/$name/$name" 45 70
  tail -3 "$out/$name/$name.txt" | cut -c1-200
done
ls "$out" | head
