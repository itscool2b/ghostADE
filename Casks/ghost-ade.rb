# Made by .github/scripts/package-manifests.mjs from the files of the last release.
cask "ghost-ade" do
  version "0.31.0"
  sha256 arm:          "fd1f4af6e8db6730dfc2c5415a1bc36f26904e32563049fca91d6a2378e279ee",
         intel:        "fd1f4af6e8db6730dfc2c5415a1bc36f26904e32563049fca91d6a2378e279ee",
         x86_64_linux: "100e545def2ae92b86369ae7bf2e42e2cdb74ccf6d40b08b1f60174cb5dc1df4"

  on_macos do
    url "https://github.com/itscool2b/ghostADE/releases/download/v#{version}/Ghost_#{version}_universal.dmg"

    depends_on macos: :ventura

    app "Ghost.app"

    uninstall quit: "dev.onghost.desktop"

    zap trash: [
      "~/Library/Application Support/codes.o7.desktop",
      "~/Library/Application Support/dev.onghost.desktop",
      "~/Library/Application Support/si.auracode.desktop",
      "~/Library/Caches/codes.o7.desktop",
      "~/Library/Caches/dev.onghost.desktop",
      "~/Library/Caches/si.auracode.desktop",
      "~/Library/HTTPStorages/codes.o7.desktop",
      "~/Library/HTTPStorages/codes.o7.desktop.binarycookies",
      "~/Library/HTTPStorages/dev.onghost.desktop",
      "~/Library/HTTPStorages/dev.onghost.desktop.binarycookies",
      "~/Library/HTTPStorages/si.auracode.desktop",
      "~/Library/HTTPStorages/si.auracode.desktop.binarycookies",
      "~/Library/LaunchAgents/codes.o7.open-at-sign-in.plist",
      "~/Library/LaunchAgents/dev.onghost.open-at-sign-in.plist",
      "~/Library/Logs/codes.o7.desktop",
      "~/Library/Logs/dev.onghost.desktop",
      "~/Library/Logs/si.auracode.desktop",
      "~/Library/Preferences/codes.o7.desktop.plist",
      "~/Library/Preferences/dev.onghost.desktop.plist",
      "~/Library/Preferences/si.auracode.desktop.plist",
      "~/Library/Saved Application State/codes.o7.desktop.savedState",
      "~/Library/Saved Application State/dev.onghost.desktop.savedState",
      "~/Library/Saved Application State/si.auracode.desktop.savedState",
      "~/Library/WebKit/codes.o7.desktop",
      "~/Library/WebKit/dev.onghost.desktop",
      "~/Library/WebKit/si.auracode.desktop",
    ]
  end
  on_linux do
    url "https://github.com/itscool2b/ghostADE/releases/download/v#{version}/Ghost_#{version}_amd64.AppImage"

    depends_on arch: :x86_64

    app_image "Ghost_#{version}_amd64.AppImage", target: "Ghost.AppImage"

    zap trash: [
      "~/.cache/codes.o7.desktop",
      "~/.cache/dev.onghost.desktop",
      "~/.cache/si.auracode.desktop",
      "~/.config/autostart/ghost.desktop",
      "~/.config/autostart/o7.desktop",
      "~/.config/codes.o7.desktop",
      "~/.config/dev.onghost.desktop",
      "~/.config/si.auracode.desktop",
      "~/.local/share/codes.o7.desktop",
      "~/.local/share/dev.onghost.desktop",
      "~/.local/share/si.auracode.desktop",
    ]
  end

  name "Ghost ADE"
  desc "One home for all your coding agents"
  homepage "https://onghost.dev/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
end
