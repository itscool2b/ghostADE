// Writes what package managers read, from the list of files the last release put online
// (apps/web/app/release-catalog.json): Homebrew's cask, Scoop's manifest and winget's three
// files. Publish runs it in the step that commits that list, so nobody keeps them up by hand.
// What each of them does with Ghost is in docs/releases.md, "Package managers".
//
// Usage: node .github/scripts/package-manifests.mjs [--sums <SHA256SUMS>]
// With --sums, the release's own SHA256SUMS has to agree with the list.
//
// Everything is checked and made before anything is written: a list this cannot trust changes no
// file and ends with the reason.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Where every release is. The site's own links count a download, so they never go in here. */
const REPOSITORY = "https://github.com/itscool2b/ghostADE";
/** The name Homebrew and Scoop know Ghost by. Plain `ghost` is too common a word for either. */
export const TOKEN = "ghost-ade";
/** winget's: the publisher Windows shows for the app, then the name of the product. */
export const WINGET_ID = "Ghost.GhostADE";
const WINGET_SCHEMA = "1.28.0";

/** The packages a package manager can install. Every other file of a release is left alone. */
const PACKAGES = {
  mac: "macos_universal_dmg",
  linux: "linux_x64_appimage",
  windows: "windows_x64_nsis",
  windowsArm: "windows_arm64_nsis",
};

/** The app's identifier, and the two it had under its earlier names, whose folders it may have
 * left behind (crates/ghost-core/src/uninstall/targets.rs). */
const IDENTIFIERS = ["dev.onghost.desktop", "codes.o7.desktop", "si.auracode.desktop"];
/** What starts Ghost at sign-in, by the same names (crates/ghost-core/src/uninstall). */
const LAUNCH_AGENTS = ["dev.onghost.open-at-sign-in", "codes.o7.open-at-sign-in"];
const AUTOSTART_ENTRIES = ["ghost.desktop", "o7.desktop"];

/** Homebrew's name for the oldest macOS the app opens on. */
const MACOS = { 13: "ventura", 14: "sonoma", 15: "sequoia", 26: "tahoe" };

/** `SHA256SUMS` as a map from a file's name to its hash. */
export function sums(text) {
  const listed = new Map();
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const found = /^([0-9a-f]{64}) [ *](\S+)$/u.exec(line);
    if (!found) throw new Error(`SHA256SUMS has a line that is not a hash and a file: ${line}`);
    listed.set(found[2], found[1]);
  }
  return listed;
}

/** The release in the site's list, its packages checked; throws on anything out of order. */
export function released(catalogue, listed = null) {
  const release = catalogue?.release;
  if (!release) throw new Error("The list of files names no release.");
  const { version, channel, pub_date: published } = release;
  if (channel !== "stable") throw new Error(`Only a stable release is offered, not ${channel}.`);
  if (!/^\d+\.\d+\.\d+$/u.test(version ?? "")) {
    throw new Error(`The version must be three plain numbers, not ${JSON.stringify(version)}.`);
  }
  const date = /^(\d{4}-\d{2}-\d{2})T/u.exec(published ?? "")?.[1];
  if (!date) throw new Error(`${JSON.stringify(published)} is not the date of a release.`);
  const packages = Object.fromEntries(
    Object.entries(PACKAGES).map(([name, kind]) => {
      const found = (release.downloads ?? []).filter((download) => download.kind === kind);
      if (found.length !== 1) throw new Error(`Expected one ${kind}, found ${found.length}.`);
      const { file, url, sha256 } = found[0];
      // One version in a plain name: package managers make the next address from this one.
      if (!/^[A-Za-z0-9][\w.-]*$/u.test(file ?? "") || file.split(version).length !== 2) {
        throw new Error(`${JSON.stringify(file)} is not a file of version ${version}.`);
      }
      if (url !== `${REPOSITORY}/releases/download/v${version}/${file}`) {
        throw new Error(`${file} is at an address that is not the release's: ${url}`);
      }
      if (!/^[0-9a-f]{64}$/u.test(sha256 ?? "")) throw new Error(`${file} has no SHA-256.`);
      if (listed && listed.get(file) !== sha256) {
        throw new Error(`${file} has another SHA-256 in the release's SHA256SUMS.`);
      }
      return [name, { file, url, sha256 }];
    }),
  );
  return { version, date, packages };
}

/** What the app says about itself (apps/desktop/src-tauri/tauri.conf.json). */
export function described({ productName, bundle }) {
  const sentence = bundle.shortDescription;
  const macos = MACOS[Number.parseInt(bundle.macOS.minimumSystemVersion, 10)];
  if (!macos) throw new Error(`Homebrew's name for macOS ${bundle.macOS.minimumSystemVersion}?`);
  return {
    name: productName,
    publisher: bundle.publisher,
    copyright: bundle.copyright,
    homepage: bundle.homepage,
    sentence,
    description: bundle.longDescription,
    macos,
  };
}

/** A file's address with the version left to `variable`, for the package managers' own checks. */
function address({ url }, version, variable) {
  return url.replaceAll(version, () => variable);
}

/** Homebrew's order: sorted without regard to case. */
function sorted(paths) {
  const key = (path) => path.toLowerCase();
  return [...paths].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

function rubyList(paths, indent) {
  return sorted(paths)
    .map((path) => `${indent}  "${path}",\n`)
    .join("");
}

/** Homebrew's cask, for macOS and for Linux. */
export function cask({ version, packages }, app) {
  const { mac, linux } = packages;
  const file = linux.file.replace(version, () => "#{version}");
  const macTraces = IDENTIFIERS.flatMap((id) => [
    `~/Library/Application Support/${id}`,
    `~/Library/Caches/${id}`,
    `~/Library/HTTPStorages/${id}`,
    `~/Library/HTTPStorages/${id}.binarycookies`,
    `~/Library/Logs/${id}`,
    `~/Library/Preferences/${id}.plist`,
    `~/Library/Saved Application State/${id}.savedState`,
    `~/Library/WebKit/${id}`,
  ]).concat(LAUNCH_AGENTS.map((label) => `~/Library/LaunchAgents/${label}.plist`));
  const linuxTraces = IDENTIFIERS.flatMap((id) => [
    `~/.cache/${id}`,
    `~/.config/${id}`,
    `~/.local/share/${id}`,
  ]).concat(AUTOSTART_ENTRIES.map((name) => `~/.config/autostart/${name}`));
  return `# Made by .github/scripts/package-manifests.mjs from the files of the last release.
cask "${TOKEN}" do
  version "${version}"
  sha256 arm:          "${mac.sha256}",
         intel:        "${mac.sha256}",
         x86_64_linux: "${linux.sha256}"

  on_macos do
    url "${address(mac, version, "#{version}")}"

    depends_on macos: :${app.macos}

    app "${app.name}.app"

    uninstall quit: "${IDENTIFIERS[0]}"

    zap trash: [
${rubyList(macTraces, "    ")}    ]
  end
  on_linux do
    url "${address(linux, version, "#{version}")}"

    depends_on arch: :x86_64

    app_image "${file}", target: "${app.name}.AppImage"

    zap trash: [
${rubyList(linuxTraces, "    ")}    ]
  end

  name "Ghost ADE"
  desc "${app.sentence.replace(/\.$/u, "")}"
  homepage "${app.homepage}/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
end
`;
}

/** Where Windows keeps what Ghost's own setup installed, for one person. */
const INSTALLED = [
  "$ghost = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Ghost' -ErrorAction Ignore",
  "$program = \"$($ghost.InstallLocation)\".Trim('\"') + '\\ghost.exe'",
  "$open = Get-Process ghost -ErrorAction Ignore | Where-Object { $_.Path -eq $program }",
];

/**
 * Scoop's manifest. Ghost updates itself where its own setup put it, so Scoop runs that setup and
 * its uninstaller and unpacks nothing. Both of them end a Ghost that is open without asking, so a
 * Ghost that is open is left to its own update, and is not uninstalled.
 */
export function scoop({ version, packages }, app) {
  const { windows, windowsArm } = packages;
  const next = (file) => ({ url: address(file, version, "$version") });
  return {
    "##": "Made by .github/scripts/package-manifests.mjs from the files of the last release.",
    version,
    description: app.sentence,
    homepage: app.homepage,
    license: "MIT",
    notes: [
      "Ghost is installed by its own setup, in %LOCALAPPDATA%\\Ghost, and updates itself there.",
      `'scoop hold ${TOKEN}' keeps Scoop from downloading each new version a second time.`,
      `'scoop uninstall ${TOKEN}' keeps your chats and settings; with --purge they go too.`,
    ],
    architecture: {
      "64bit": { url: windows.url, hash: windows.sha256 },
      arm64: { url: windowsArm.url, hash: windowsArm.sha256 },
    },
    pre_install:
      "if ($global) { abort 'Ghost is installed for one person. Install it without --global.' }",
    installer: {
      script: [
        ...INSTALLED,
        "if ((Test-Path -LiteralPath $program) -and ($ghost.DisplayVersion -as [version]) -ge [version] $version) {",
        '    info "Ghost $($ghost.DisplayVersion) is here already."',
        "} elseif ($open) {",
        "    warn 'Ghost is open, so it was left as it is. It updates itself: press Update in its window.'",
        "} else {",
        "    $setup = Start-Process -FilePath \"$dir\\$fname\" -ArgumentList '/S' -Wait -PassThru",
        // No process at all is what a blocked setup leaves behind, and it has no code.
        '    if ($setup.ExitCode -ne 0) { abort "Ghost was not installed. The code of its setup: $($setup.ExitCode)." }',
        "}",
        'Remove-Item -LiteralPath "$dir\\$fname"',
      ],
    },
    uninstaller: {
      script: [
        "if ($cmd -eq 'uninstall') {",
        ...INSTALLED.map((line) => `    ${line}`),
        "    if ($open) { abort 'Ghost is open. Quit it, then run this again.' }",
        '    $uninstaller = "$($ghost.UninstallString)".Trim(\'"\')',
        "    if ($uninstaller -and (Test-Path -LiteralPath $uninstaller)) {",
        "        $words = if ($purge) { '/S' } else { '/S', '/KEEPDATA' }",
        "        Start-Process -FilePath $uninstaller -ArgumentList $words -Wait",
        '        if (Test-Path -LiteralPath $program) { abort "Ghost could not be removed. Uninstall it in Windows\' settings." }',
        "    }",
        "}",
      ],
    },
    checkver: { github: REPOSITORY },
    autoupdate: {
      architecture: { "64bit": next(windows), arm64: next(windowsArm) },
      hash: { url: "$baseurl/SHA256SUMS" },
    },
  };
}

/** A YAML value, in quotes only where YAML would read something else into it. */
function scalar(value) {
  const plain = /^[A-Za-z0-9](?:[^:#]|:(?=\S)|(?<=\S)#)*$/u.test(value) && !/\s$/u.test(value);
  return plain ? value : `'${value.replaceAll("'", "''")}'`;
}

function winget(kind, lines) {
  return `# Made by .github/scripts/package-manifests.mjs from the files of the last release.
# yaml-language-server: $schema=https://aka.ms/winget-manifest.${kind}.${WINGET_SCHEMA}.schema.json

${lines.join("\n")}
ManifestType: ${kind}
ManifestVersion: ${WINGET_SCHEMA}
`;
}

/** winget's three files, by name. */
export function wingetFiles({ version, date, packages }, app) {
  const { windows, windowsArm } = packages;
  const same = [`PackageIdentifier: ${WINGET_ID}`, `PackageVersion: ${version}`];
  const installer = (architecture, { url, sha256 }) => [
    `  - Architecture: ${architecture}`,
    `    InstallerUrl: ${url}`,
    `    InstallerSha256: ${sha256.toUpperCase()}`,
  ];
  return {
    [`${WINGET_ID}.yaml`]: winget("version", [...same, "DefaultLocale: en-US"]),
    // An upgrade runs the setup over the installed app, as Ghost's own does: taking the old one
    // out first would take what the person set along. The silent setup ends a Ghost that is open,
    // and Ghost updates itself, so `winget upgrade --all` passes over it.
    [`${WINGET_ID}.installer.yaml`]: winget("installer", [
      ...same,
      "MinimumOSVersion: 10.0.0.0",
      "InstallerType: nullsoft",
      "Scope: user",
      "InstallModes:",
      "  - interactive",
      "  - silent",
      "  - silentWithProgress",
      "UpgradeBehavior: install",
      "RequireExplicitUpgrade: true",
      `ProductCode: ${scalar(app.name)}`,
      `ReleaseDate: ${date}`,
      "AppsAndFeaturesEntries:",
      `  - DisplayName: ${scalar(app.name)}`,
      `    Publisher: ${scalar(app.publisher)}`,
      `    ProductCode: ${scalar(app.name)}`,
      "InstallationMetadata:",
      `  DefaultInstallLocation: ${scalar(`%LocalAppData%\\${app.name}`)}`,
      "Installers:",
      ...installer("x64", windows),
      ...installer("arm64", windowsArm),
    ]),
    [`${WINGET_ID}.locale.en-US.yaml`]: winget("defaultLocale", [
      ...same,
      "PackageLocale: en-US",
      `Publisher: ${scalar(app.publisher)}`,
      `PublisherUrl: ${app.homepage}`,
      `PublisherSupportUrl: ${REPOSITORY}/issues`,
      `PrivacyUrl: ${app.homepage}/privacy`,
      "PackageName: Ghost ADE",
      `PackageUrl: ${app.homepage}`,
      "License: MIT",
      `LicenseUrl: ${REPOSITORY}/blob/main/LICENSE`,
      `Copyright: ${scalar(app.copyright)}`,
      `ShortDescription: ${scalar(app.sentence)}`,
      `Description: ${scalar(app.description)}`,
      `Moniker: ${TOKEN}`,
      "Tags:",
      "  - agents",
      "  - ai",
      "  - coding",
      "  - developer-tools",
      "  - git",
      `ReleaseNotesUrl: ${REPOSITORY}/releases/tag/v${version}`,
      `InstallationNotes: ${scalar("Ghost updates itself, so 'winget upgrade --all' passes over it.")}`,
    ]),
  };
}

/** Every file, by its path in the repository. */
export function manifests(release, app) {
  return new Map([
    [`Casks/${TOKEN}.rb`, cask(release, app)],
    [`bucket/${TOKEN}.json`, `${JSON.stringify(scoop(release, app), null, 2)}\n`],
    ...Object.entries(wingetFiles(release, app)).map(([name, text]) => [
      `packaging/winget/${name}`,
      text,
    ]),
  ]);
}

/** What the repository in `root` should hold for the release in its own list. */
export function manifestsOf(root, sumsFile = null) {
  const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
  const listed = sumsFile && sums(readFileSync(sumsFile, "utf8"));
  return manifests(
    released(json("apps/web/app/release-catalog.json"), listed),
    described(json("apps/desktop/src-tauri/tauri.conf.json")),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [flag, sumsFile, ...more] = process.argv.slice(2);
  if ((flag && (flag !== "--sums" || !sumsFile)) || more.length > 0) {
    console.error("Usage: node .github/scripts/package-manifests.mjs [--sums <SHA256SUMS>]");
    process.exit(2);
  }
  try {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const files = manifestsOf(root, sumsFile);
    for (const [path, text] of files) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    console.log(`Package managers: wrote ${[...files.keys()].join(", ")}.`);
  } catch (error) {
    console.error(`The package managers' files were not written. ${error.message}`);
    process.exit(1);
  }
}
