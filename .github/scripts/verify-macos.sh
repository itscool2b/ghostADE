#!/usr/bin/env bash
# Tauri staples the app before building the DMG and the signed updater. Only the DMG
# can change here. Verify the app people receive through each path before upload.
set -euo pipefail
shopt -s nullglob

fail() {
  echo "::error::$1" >&2
  exit 1
}

[[ ${APPLE_TEAM_ID:-} =~ ^[A-Z0-9]{10}$ ]] || fail "Invalid Apple team ID"
: "${APPLE_ID:?}" "${APPLE_PASSWORD:?}" "${RUNNER_TEMP:?}" "${BUILD_VERSION:?}"
bundle="target/universal-apple-darwin/release/bundle"
images=("$bundle"/dmg/*.dmg)
archives=("$bundle"/macos/*.app.tar.gz)
[[ ${#images[@]} == 1 && ${#archives[@]} == 1 ]] || fail "Expected one DMG and one updater"
dmg=${images[0]}
archive=${archives[0]}
[[ -s "$archive.sig" ]] || fail "Missing updater signature"

requirement="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"$APPLE_TEAM_ID\""
verify_app() {
  local app=$1
  local plist="$app/Contents/Info.plist"
  codesign --verify --deep --strict --all-architectures -R="$requirement" "$app"
  [[ $(plutil -extract CFBundleIdentifier raw "$plist") == dev.onghost.desktop ]] || fail "Wrong Mac app"
  [[ $(plutil -extract CFBundleShortVersionString raw "$plist") == "$BUILD_VERSION" ]] || fail "Wrong Mac version"
  # Without its layers macOS 26 shades the icon, and frames it where it is small (app-icons.mjs).
  [[ $(plutil -extract CFBundleIconName raw "$plist") == Icon && -s "$app/Contents/Resources/Assets.car" ]] ||
    fail "The icon's layers are missing"
  lipo "$app/Contents/MacOS/ghost" -verify_arch arm64 x86_64
  xcrun stapler validate "$app"
  spctl --assess --type execute "$app"
}

scratch=$(mktemp -d "$RUNNER_TEMP/ghost-verify.XXXXXX")
mkdir "$scratch/update"
tar -xzf "$archive" -C "$scratch/update"
verify_app "$scratch/update/Ghost.app"
codesign --verify --strict -R="$requirement" "$dmg"
xcrun notarytool submit "$dmg" --wait --output-format json \
  --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_PASSWORD" \
  > "$scratch/submission.json"
jq -e '.status == "Accepted"' "$scratch/submission.json" >/dev/null || {
  jq '{id, status, message}' "$scratch/submission.json" >&2
  fail "Apple did not accept the DMG"
}
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
codesign --verify --strict -R="$requirement" "$dmg"
spctl --assess --type open --context context:primary-signature "$dmg"
hdiutil attach -readonly -nobrowse -mountpoint "$scratch/disk" "$dmg"
trap 'hdiutil detach "$scratch/disk"' EXIT
verify_app "$scratch/disk/Ghost.app"
