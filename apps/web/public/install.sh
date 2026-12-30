#!/bin/sh
# Ghost server for Linux. Read the script before running it as your ordinary user.
set -eu
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[ "$(id -u)" != 0 ] || fail "Install Ghost as your regular Linux user."
[ "$(uname -s)" = Linux ] || fail "Ghost for a server needs Linux."
case "$(uname -m)" in
  x86_64|amd64) arch=x64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) fail "Choose a Linux x64 or ARM64 machine." ;;
esac
case "${HOME:-}" in /*) ;; *) fail "Set HOME to your home directory." ;; esac
bin="$HOME/.local/bin"
lib="$HOME/.local/lib/ghost-serve"
if [ -e "$bin/ghost" ] || [ -L "$bin/ghost" ]; then
  [ "$(readlink "$bin/ghost" || :)" = "$lib/ghost" ] || fail "Another program already uses ~/.local/bin/ghost."
fi
mkdir -p "$bin" "$lib"
work=$(mktemp -d "$lib/.install.XXXXXXXX")
trap 'rm -f "$work/list" "$work/sums" "$work/archive" "$work/ghost"; rmdir "$work"' EXIT
trap 'exit 1' HUP INT TERM
fetch() {
  curl -q --proto '=https' --proto-redir '=https' -fsSL --max-time 180 --max-filesize "$3" -o "$2" "$1"
}
# The website pins both hashes from the signature-verified release stage. Check the
# independent GitHub checksum list too, and extract only the expected executable.
fetch https://onghost.dev/server-release.txt "$work/list" 4096
row=$(grep -E "^[0-9a-f]{64}  ghost-serve_[0-9]+\\.[0-9]+\\.[0-9]+_linux_${arch}\\.tar\\.gz$" "$work/list") || fail "No verified server release for this machine."
[ "$(printf '%s\n' "$row" | wc -l)" -eq 1 ] || fail "Ambiguous server release."
file=${row#*  }
version=${file#ghost-serve_}
version=${version%%_*}
release="https://github.com/itscool2b/ghostADE/releases/download/v$version"
fetch "$release/SHA256SUMS" "$work/sums" 65536
[ "$(grep -Fxc -- "$row" "$work/sums")" = 1 ] || fail "The published checksums disagree."
fetch "$release/$file" "$work/archive" 536870912
printf '%s  %s\n' "${row%% *}" "$work/archive" | sha256sum --check --status || fail "The server archive failed its integrity check."
[ "$(tar -tzf "$work/archive")" = ghost ] || fail "Unexpected server archive."
tar -xOzf "$work/archive" ghost >"$work/ghost"
chmod 700 "$work/ghost"
[ "$("$work/ghost" serve --version)" = "Ghost $version" ] || fail "Wrong server version."
mv -fT "$work/ghost" "$lib/ghost"
[ -L "$bin/ghost" ] || ln -s "$lib/ghost" "$bin/ghost"
printf 'Installed Ghost %s in ~/.local/bin/ghost.\n' "$version"
printf '%s\n' 'Start ~/.local/bin/ghost serve or run ~/.local/bin/ghost serve --install for a user service.'
