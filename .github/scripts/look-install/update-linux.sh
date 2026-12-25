#!/usr/bin/env bash
# Throwaway: the released Ghost on GitHub's Linux with a profile of its own (one on the default look, one in Void), then the new
# one in its place: .deb over .deb, AppImage over AppImage, .rpm over .rpm in Fedora.
#   bash update-linux.sh <out> <old bundles> <new bundles>
set -u
out="$1"; old="$2"; new="$3"; mkdir -p "$out"
exec > >(tee -a "$out/update.txt") 2>&1
one() { find "$1" -name "*$2" | head -1; }
name="$(dpkg-deb -f "$(one "$new" .deb)" Package)"; echo "the package: $(dpkg-deb -f "$(one "$old" .deb)" Package) then $name"
sudo apt-get update -qq
# The released package does not name the BLAS library its program wants: it is put there by hand, or it would not start.
sudo apt-get install -y -qq "$(realpath "$(one "$old" .deb)")" libblas3 liblapack3 xvfb openbox imagemagick dbus-x11 xdotool > "$out/apt-old.txt" 2>&1; echo "apt, the released one: $?"
program="$(dpkg -L "$name" | grep -E '^/usr/bin/' | head -1)"; echo "its program: $program"
look() { # look <name> <program> <data>
  xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- bash -c '
    openbox & sleep 1
    GHOST_DATA_DIR="'"$3"'" WEBKIT_DISABLE_DMABUF_RENDERER=1 GDK_BACKEND=x11 '"$2"' > "'"$out/$1"'.log" 2>&1 & app=$!
    sleep 12; import -window root "'"$out/$1"'-12.png"; sleep 6; import -window root "'"$out/$1"'-18.png"
    kill -0 $app && echo "'"$1"' runs" || echo "'"$1"' ended"; kill $app; sleep 3' 2>&1 | grep -v "^$\|openbox\|dbus"
}
saved() { find "$1" -name onboarding.json | head -1 | xargs cat | tr -s ' \n' ' ' | cut -c1-600; echo; }
through() { # setup counted as done, in the theme named, if any
  node -e 'const fs=require("fs");const [f,theme]=process.argv.slice(1);const all=JSON.parse(fs.readFileSync(f,"utf8"));all.boot_seen=true;all.preferences.completed=true;all.preferences.step="project";if(theme)all.preferences.theme=theme;fs.writeFileSync(f,JSON.stringify(all));' "$(find "$1" -name onboarding.json | head -1)" "${2:-}"
}
for who in default void; do
  data="$RUNNER_TEMP/$who-data"; echo "== $who, the released Ghost"
  look "old-$who-first" "$program" "$data"; saved "$data"
  if [ $who = void ]; then through "$data" void; else through "$data"; fi
  look "old-$who-at-work" "$program" "$data"; saved "$data"
  cp -R "$data" "$data-image"
done
echo "== the update"
sudo apt-get install -y -qq "$(realpath "$(one "$new" .deb)")" > "$out/apt-new.txt" 2>&1; echo "apt, the new one over it: $?"
dpkg -s "$name" | grep -E '^(Status|Version)'; echo "menu entries: $(ls /usr/share/applications | grep -i ghost | tr '\n' ' ')"
echo "icons: $(find /usr/share/icons -iname '*ghost*' | sort | tr '\n' ' ')"; dpkg --verify "$name" && echo "every file of it is as it came"
for who in default void; do echo "== $who, after the update"; look "new-$who-card" "$program" "$RUNNER_TEMP/$who-data"; saved "$RUNNER_TEMP/$who-data"; done
echo "== the AppImage, on data the released one wrote"
image="$(realpath "$(one "$new" .AppImage)")"; chmod +x "$image"; export APPIMAGE_EXTRACT_AND_RUN=1
for who in default void; do look "new-image-$who" "$image" "$RUNNER_TEMP/$who-data-image"; done
echo "== Fedora"
mkdir -p "$RUNNER_TEMP/rpms"; cp "$(one "$old" .rpm)" "$RUNNER_TEMP/rpms/old.rpm"; cp "$(one "$new" .rpm)" "$RUNNER_TEMP/rpms/new.rpm"
timeout 420 docker run --rm -v "$RUNNER_TEMP/rpms:/rpms:ro" fedora:latest bash -c 'dnf install -y -q /rpms/old.rpm > /tmp/dnf.txt 2>&1; echo "the released one: $?"; dnf install -y -q /rpms/new.rpm > /tmp/dnf2.txt 2>&1; echo "the new one over it: $?"; tail -3 /tmp/dnf2.txt; n="$(rpm -qp --qf %{NAME} /rpms/new.rpm)"; rpm -q "$n"; rpm -V "$n" && echo "every file of it is as it came"; ldd "$(rpm -ql "$n" | grep ^/usr/bin/ | head -1)" | grep "not found" || echo "every library is there"'
exit 0
