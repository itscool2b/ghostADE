#!/usr/bin/env bash
# Installs the Linux packages a build made the way a person does, on systems that have nothing of the
# build machine, asks there whether Ghost finds every library it needs, and takes them out again.
#
# The build machine cannot tell: it has whatever the program was linked to, whether the packages ask
# for it or not. That is how Ghost came to be installed and not to start: the speech engine had linked
# a BLAS library it found on GitHub's Ubuntu, and neither package named it (December 2026).
#
# Run by the Build and the Publish workflow on Linux, before the packages are uploaded.
#   test-linux-packages.sh <bundle folder>    such as target/x86_64-unknown-linux-gnu/release/bundle
# shellcheck disable=SC2016 # What stands in single quotes is expanded inside those systems, not here.
set -euo pipefail

bundle="$(cd "${1:?the bundle folder}" && pwd)"
logs="$(mktemp -d)"

# The one file of a kind this build made.
only() {
  local found
  found="$(find "$bundle/$1" -maxdepth 1 -type f -name "*.$1")"
  if [[ "$(grep -c . <<<"$found")" != 1 ]]; then
    echo "::error::Expected one .$1 in $bundle/$1, found: ${found:-none}" >&2
    return 1
  fi
  echo "$found"
}
deb="$(only deb)"
rpm="$(only rpm)"

# Run inside each system, once the package is in: every program and library of the package, asked of
# the system's own loader. $1 lists the package's files.
ask='
asked=0; lacking=0
while IFS= read -r file; do
  if [[ ! -f "$file" || -L "$file" || "$(head -c 4 "$file" | tail -c 3 | tr -d "\0")" != ELF ]]; then continue; fi
  asked=$((asked + 1))
  if missing="$(ldd "$file" | grep "not found")"; then
    lacking=1; echo "$file needs what the package does not ask for:"; echo "$missing"
  fi
done < <($1)
if [[ $asked == 0 ]]; then echo "no program in the package"; exit 1; fi
if [[ $lacking != 0 ]]; then exit 1; fi
echo "Ghost finds every library it needs ($asked files asked)"
'
# Then, what docs/uninstall.md says of removing the package: the app goes with every file of its own,
# and what is in a person's folders is not the package's to touch. $1 lists its files, $2 removes it.
leave='
data="$HOME/.local/share/dev.onghost.desktop/device.json"
start="$HOME/.config/autostart/ghost.desktop"
for mine in "$data" "$start"; do mkdir -p "$(dirname "$mine")"; echo "$mine" >"$mine"; done
theirs=()
while IFS= read -r file; do
  if [[ -f "$file" || -L "$file" ]]; then theirs+=("$file"); fi
done < <($1)
$2 >/dev/null
for file in "${theirs[@]}"; do
  if [[ -e "$file" || -L "$file" ]]; then echo "$file stayed when the package went"; exit 1; fi
done
for mine in "$data" "$start"; do
  if [[ "$(cat "$mine" 2>&1)" != "$mine" ]]; then echo "The package touched $mine"; exit 1; fi
done
echo "Ghost finds every library it needs, and its ${#theirs[@]} files go with the package"
'
debian='
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=5 -qq update
apt-get -o Acquire::Retries=5 -qq install --yes --no-install-recommends /package/ghost.deb >/dev/null
bash -euc "$ASK" ask "dpkg -L ghost"
bash -euc "$LEAVE" leave "dpkg -L ghost" "apt-get -qq remove --yes ghost"
'
fedora='
dnf --quiet --assumeyes --setopt=retries=20 --setopt=install_weak_deps=False install /package/ghost.rpm >/dev/null
bash -euc "$ASK" ask "rpm -qlp /package/ghost.rpm"
bash -euc "$LEAVE" leave "rpm -qlp /package/ghost.rpm" "dnf --quiet --assumeyes remove ghost"
'

# system, package, what to do there
check() {
  docker run --rm --volume "$2:/package/ghost.${2##*.}:ro" --env ASK="$ask" --env LEAVE="$leave" \
    "$1" bash -euc "$3" >"$logs/${1//[^a-z0-9]/-}.txt" 2>&1
}
declare -A runs
# The oldest Ubuntu the packages are built for, the one after it, Debian and Fedora as they are now.
for system in ubuntu:22.04 ubuntu:24.04 debian:stable-slim; do
  check "$system" "$deb" "$debian" &
  runs[$system]=$!
done
check fedora:latest "$rpm" "$fedora" &
runs[fedora:latest]=$!

failed=0
for system in "${!runs[@]}"; do
  if wait "${runs[$system]}"; then
    echo "ok   $system: $(tail -n 1 "$logs/${system//[^a-z0-9]/-}.txt")"
  else
    failed=1
    echo "::error::The package does not work on a fresh $system"
    tail -n 25 "$logs/${system//[^a-z0-9]/-}.txt"
  fi
done
exit "$failed"
