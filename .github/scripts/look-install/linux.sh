#!/usr/bin/env bash
# Throwaway: the .deb installed with apt and opened, the AppImage opened, the .rpm put into Fedora, on GitHub's Linux.
set -u
out="$1"; from="$2"; mkdir -p "$out"
deb="$(find "$from" -name '*.deb' | head -1)"; image="$(find "$from" -name '*.AppImage' | head -1)"; rpm="$(find "$from" -name '*.rpm' | head -1)"
{ . /etc/os-release; echo "$PRETTY_NAME"; ls -la "$deb" "$image" "$rpm"; } | tee "$out/linux.txt"
sudo apt-get update -qq
sudo apt-get install -y -qq "$(realpath "$deb")" xvfb openbox imagemagick desktop-file-utils dbus-x11 xdotool > "$out/apt.txt" 2>&1; echo "apt ended with $?" | tee -a "$out/linux.txt"
{ dpkg -s "$(dpkg-deb -f "$deb" Package)" | grep -E '^(Package|Status|Version|Maintainer|Description|Homepage|Section)'; dpkg -L "$(dpkg-deb -f "$deb" Package)" | grep -E 'applications|icons|bin/|doc' ; for file in /usr/share/applications/*host*.desktop; do echo "== $file"; cat "$file"; desktop-file-validate "$file" && echo "valid"; done; } | tee -a "$out/linux.txt"
find /usr/share/icons -iname '*ghost*' -exec cp {} "$out/" \; 2>/dev/null
i=0; for icon in $(find /usr/share/icons -iname '*ghost*.png'); do i=$((i+1)); cp "$icon" "$out/icon-$(echo "$icon" | sed -E 's#.*/hicolor/([^/]+)/.*#\1#').png"; done
look() { # look <name> <program>
  xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- bash -c '
    openbox & sleep 1
    GHOST_DATA_DIR="$(mktemp -d)" WEBKIT_DISABLE_DMABUF_RENDERER=1 GDK_BACKEND=x11 '"$2"' > "'"$out/$1"'.log" 2>&1 & app=$!
    for at in 5 8 10; do sleep $at; import -window root "'"$out/$1"'-$at.png"; done
    xdotool search --name "" getwindowname 2>/dev/null | sort -u | head; kill -0 $app && echo "'"$1"' runs" || echo "'"$1"' ended"
    kill $app; sleep 2' 2>&1 | tee -a "$out/linux.txt"
}
look deb "$(dpkg -L "$(dpkg-deb -f "$deb" Package)" | grep -E '^/usr/bin/' | head -1)"
chmod +x "$image"; export APPIMAGE_EXTRACT_AND_RUN=1
look appimage "$(realpath "$image")"
sudo apt-get remove -y -qq "$(dpkg-deb -f "$deb" Package)" >> "$out/apt.txt" 2>&1; echo "taken away: $?, left: $(ls /usr/share/applications | grep -ci ghost)" | tee -a "$out/linux.txt"
timeout 420 docker run --rm -v "$(realpath "$rpm"):/ghost.rpm:ro" fedora:latest bash -c 'dnf install -y -q /ghost.rpm > /tmp/dnf.txt 2>&1; echo "dnf ended with $?"; tail -3 /tmp/dnf.txt; . /etc/os-release; echo "$PRETTY_NAME"; rpm -qi "$(rpm -qp --qf %{NAME} /ghost.rpm)" | head -12; ldd "$(rpm -qlp /ghost.rpm | grep ^/usr/bin/ | head -1)" | grep "not found" || echo "every library is there"' 2>&1 | tee -a "$out/linux.txt"
exit 0
