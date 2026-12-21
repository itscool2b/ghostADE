#!/usr/bin/env bash
# Exercise the release gate on Linux with simulated Apple tools and a real archive.
set -euo pipefail
script="$PWD/.github/scripts/verify-macos.sh"
scratch=$(cd "${TMPDIR:-/tmp}" && pwd -P)
work=$(mktemp -d "$scratch/ghost-macos-tests.XXXXXX")
cleanup() {
  cd "$scratch" || return 1
  [[ $(dirname "$work") == "$scratch" && $(basename "$work") == ghost-macos-tests.* ]] || return 1
  rm -rf -- "$work"
}
trap cleanup EXIT
cd "$work"
export RUNNER_TEMP="$work" BUILD_VERSION=1.2.3
export APPLE_TEAM_ID=TESTTEAM01 APPLE_ID=fixture APPLE_PASSWORD=fixture
export PATH="$work/bin:$PATH"
bundle=target/universal-apple-darwin/release/bundle
archive="$bundle/macos/Ghost.app.tar.gz"
mkdir -p "$bundle/dmg" "$bundle/macos" bin Ghost.app
touch "$bundle/dmg/Ghost.dmg"
tar -czf "$archive" Ghost.app

cat > bin/mock <<'MOCK'
#!/usr/bin/env bash
set -eu
case "${0##*/}" in
  codesign)
    [[ "$*" == *"subject.OU] = \"TESTTEAM01\""* ]] || exit 1
    [[ "$*" != *"/update/"* || $failure != update ]] || exit 1
    [[ "$*" != *"/disk/"* || $failure != disk ]] || exit 1
    ;;
  plutil)
    if [[ $2 == CFBundleIdentifier ]]; then echo dev.onghost.desktop
    elif [[ $failure == version ]]; then echo 0.0.1
    else echo "$BUILD_VERSION"
    fi
    ;;
  xcrun)
    if [[ $1 == notarytool ]]; then
      if [[ $failure == rejected ]]; then echo '{"status":"Invalid"}'
      else echo '{"status":"Accepted"}'
      fi
    elif [[ $2 == validate && $3 == *.dmg && $failure == ticket ]]; then exit 1
    fi
    ;;
  lipo) [[ $failure != architecture ]] || exit 1 ;;
  spctl) [[ $failure != gatekeeper ]] || exit 1 ;;
  hdiutil) echo "$1" >> mounts ;;
  *) exit 1 ;;
esac
MOCK
chmod +x bin/mock
for tool in codesign plutil xcrun lipo spctl hdiutil; do
  cp bin/mock "bin/$tool"
done

expect_failure() {
  if failure="$1" bash "$script" >log 2>&1; then
    echo "Release gate missed $1" >&2
    exit 1
  fi
}
expect_failure missing-signature
echo fixture > "$archive.sig"
for problem in update version rejected ticket architecture gatekeeper disk; do
  expect_failure "$problem"
done
[[ $(cat mounts) == $'attach\ndetach' ]]
: > mounts
failure=none bash "$script"
[[ $(cat mounts) == $'attach\ndetach' ]]
