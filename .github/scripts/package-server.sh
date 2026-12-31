#!/usr/bin/env bash
# Make one reproducible archive from a native static build, without reading signing keys.
set -euo pipefail
export LC_ALL=C
version=$1 arch=$2 binary=$3 output=$4
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
case "$arch" in
  x64) machine='Advanced Micro Devices X86-64' ;;
  arm64) machine='AArch64' ;;
  *) echo "Unknown Ghost server architecture" >&2; exit 1 ;;
esac
header=$(readelf -h "$binary")
[[ "$header" == *"$machine"* ]] || { echo "Wrong server architecture" >&2; exit 1; }
segments=$(readelf -l "$binary")
[[ "$segments" != *INTERP* ]] || { echo "Expected a static server" >&2; exit 1; }
[[ "$("$binary" serve --version)" == "Ghost $version" ]] || { echo "Wrong server version" >&2; exit 1; }
"$binary" serve --help | grep -F 'ghost serve pair'
mkdir -p "$output"
temp=$(mktemp -d)
trap 'rm -f "$temp/ghost"; rmdir "$temp"' EXIT
install -m 755 "$binary" "$temp/ghost"
file="$output/ghost-serve_${version}_linux_${arch}.tar.gz"
tar --owner=0 --group=0 --numeric-owner --mtime=@0 -C "$temp" -cf - ghost | gzip -n >"$file"
[[ "$(tar -tzf "$file")" == ghost ]]
tar -xOzf "$file" ghost | cmp "$binary" -
