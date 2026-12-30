import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { described, manifests, manifestsOf, released, sums } from "./package-manifests.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n");
const GENERATOR = ".github/scripts/package-manifests.mjs";
const SERVER_CATALOGUE = "apps/web/public/server-release.txt";
const CATALOGUE = "apps/web/app/release-catalog.json";
const TAURI = "apps/desktop/src-tauri/tauri.conf.json";
const FILES = [
  "Casks/ghost-ade.rb",
  "bucket/ghost-ade.json",
  "packaging/winget/Ghost.GhostADE.yaml",
  "packaging/winget/Ghost.GhostADE.installer.yaml",
  "packaging/winget/Ghost.GhostADE.locale.en-US.yaml",
];

const RELEASES = "https://github.com/itscool2b/ghostADE/releases";
const HASH = {
  mac: "a1".repeat(32),
  windows: "b2".repeat(32),
  windowsArm: "c3".repeat(32),
  linux: "d4".repeat(32),
  other: "e5".repeat(32),
};

/** A made-up release as ghost-release lists one for the site. */
function madeUp(version = "1.2.3") {
  const download = (kind, file, sha256) => ({
    kind,
    label: "A label",
    requirements: "Something",
    file,
    url: `${RELEASES}/download/v${version}/${file}`,
    sha256,
    bytes: 1000,
  });
  return {
    release: {
      channel: "stable",
      signed: true,
      version,
      pub_date: "2027-01-02T03:04:05-05:00",
      notes: "Made up.",
      checksums_url: `${RELEASES}/download/v${version}/SHA256SUMS`,
      downloads: [
        download("macos_universal_dmg", `Ghost_${version}_universal.dmg`, HASH.mac),
        download("windows_x64_nsis", `Ghost_${version}_x64-setup.exe`, HASH.windows),
        download("windows_arm64_nsis", `Ghost_${version}_arm64-setup.exe`, HASH.windowsArm),
        download("linux_x64_appimage", `Ghost_${version}_amd64.AppImage`, HASH.linux),
        download("linux_x64_deb", `Ghost_${version}_amd64.deb`, HASH.other),
      ],
    },
  };
}

/** Its SHA256SUMS, with a file the list does not have, as a release's own has. */
function madeUpSums(list = madeUp()) {
  return [...list.release.downloads, { file: "Ghost.app.tar.gz", sha256: HASH.other }]
    .map(({ file, sha256 }) => `${sha256}  ${file}\n`)
    .join("");
}

const app = described({
  productName: "Ghost",
  bundle: {
    publisher: "Ghost",
    copyright: "Copyright 2027 Somebody",
    homepage: "https://example.invalid",
    shortDescription: "One home for them all.",
    longDescription: "It does one thing: this. And another #2.",
    macOS: { minimumSystemVersion: "14.2" },
  },
});

const EXPECTED = {
  "Casks/ghost-ade.rb": `# Made by .github/scripts/package-manifests.mjs from the files of the last release.
cask "ghost-ade" do
  version "1.2.3"
  sha256 arm:          "${HASH.mac}",
         intel:        "${HASH.mac}",
         x86_64_linux: "${HASH.linux}"

  on_macos do
    url "https://github.com/itscool2b/ghostADE/releases/download/v#{version}/Ghost_#{version}_universal.dmg"

    depends_on macos: :sonoma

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
  desc "One home for them all"
  homepage "https://example.invalid/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
end
`,
  "packaging/winget/Ghost.GhostADE.yaml": `# Made by .github/scripts/package-manifests.mjs from the files of the last release.
# yaml-language-server: $schema=https://aka.ms/winget-manifest.version.1.28.0.schema.json

PackageIdentifier: Ghost.GhostADE
PackageVersion: 1.2.3
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.28.0
`,
  "packaging/winget/Ghost.GhostADE.installer.yaml": `# Made by .github/scripts/package-manifests.mjs from the files of the last release.
# yaml-language-server: $schema=https://aka.ms/winget-manifest.installer.1.28.0.schema.json

PackageIdentifier: Ghost.GhostADE
PackageVersion: 1.2.3
MinimumOSVersion: 10.0.0.0
InstallerType: nullsoft
Scope: user
InstallModes:
  - interactive
  - silent
  - silentWithProgress
UpgradeBehavior: install
RequireExplicitUpgrade: true
ProductCode: Ghost
ReleaseDate: 2027-01-02
AppsAndFeaturesEntries:
  - DisplayName: Ghost
    Publisher: Ghost
    ProductCode: Ghost
InstallationMetadata:
  DefaultInstallLocation: '%LocalAppData%\\Ghost'
Installers:
  - Architecture: x64
    InstallerUrl: https://github.com/itscool2b/ghostADE/releases/download/v1.2.3/Ghost_1.2.3_x64-setup.exe
    InstallerSha256: ${HASH.windows.toUpperCase()}
  - Architecture: arm64
    InstallerUrl: https://github.com/itscool2b/ghostADE/releases/download/v1.2.3/Ghost_1.2.3_arm64-setup.exe
    InstallerSha256: ${HASH.windowsArm.toUpperCase()}
ManifestType: installer
ManifestVersion: 1.28.0
`,
  "packaging/winget/Ghost.GhostADE.locale.en-US.yaml": `# Made by .github/scripts/package-manifests.mjs from the files of the last release.
# yaml-language-server: $schema=https://aka.ms/winget-manifest.defaultLocale.1.28.0.schema.json

PackageIdentifier: Ghost.GhostADE
PackageVersion: 1.2.3
PackageLocale: en-US
Publisher: Ghost
PublisherUrl: https://example.invalid
PublisherSupportUrl: https://github.com/itscool2b/ghostADE/issues
PrivacyUrl: https://example.invalid/privacy
PackageName: Ghost ADE
PackageUrl: https://example.invalid
License: MIT
LicenseUrl: https://github.com/itscool2b/ghostADE/blob/main/LICENSE
Copyright: Copyright 2027 Somebody
ShortDescription: One home for them all.
Description: 'It does one thing: this. And another #2.'
Moniker: ghost-ade
Tags:
  - agents
  - ai
  - coding
  - developer-tools
  - git
ReleaseNotesUrl: https://github.com/itscool2b/ghostADE/releases/tag/v1.2.3
InstallationNotes: Ghost updates itself, so 'winget upgrade --all' passes over it.
ManifestType: defaultLocale
ManifestVersion: 1.28.0
`,
};

test("a made-up release gives exactly these files", () => {
  const files = manifests(released(madeUp(), sums(madeUpSums())), app);
  assert.deepEqual([...files.keys()], FILES);
  for (const [path, text] of Object.entries(EXPECTED)) assert.equal(files.get(path), text, path);

  // The scripts in Scoop's are run further down; here is everything else.
  const {
    installer,
    uninstaller,
    pre_install: before,
    notes,
    ...rest
  } = JSON.parse(files.get("bucket/ghost-ade.json"));
  assert.ok(installer.script.length > 0 && uninstaller.script.length > 0 && before);
  assert.equal(notes.length, 3);
  assert.deepEqual(rest, {
    "##": "Made by .github/scripts/package-manifests.mjs from the files of the last release.",
    version: "1.2.3",
    description: "One home for them all.",
    homepage: "https://example.invalid",
    license: "MIT",
    architecture: {
      "64bit": { url: `${RELEASES}/download/v1.2.3/Ghost_1.2.3_x64-setup.exe`, hash: HASH.windows },
      arm64: {
        url: `${RELEASES}/download/v1.2.3/Ghost_1.2.3_arm64-setup.exe`,
        hash: HASH.windowsArm,
      },
    },
    checkver: { github: "https://github.com/itscool2b/ghostADE" },
    autoupdate: {
      architecture: {
        "64bit": { url: `${RELEASES}/download/v$version/Ghost_$version_x64-setup.exe` },
        arm64: { url: `${RELEASES}/download/v$version/Ghost_$version_arm64-setup.exe` },
      },
      hash: { url: "$baseurl/SHA256SUMS" },
    },
  });
});

test("a kind of file they do not know changes nothing: a release may gain more", () => {
  const more = madeUp();
  more.release.downloads.unshift({
    kind: "linux_x64_server",
    file: "ghost-serve_1.2.3_linux_x64.tar.gz",
    url: `${RELEASES}/download/v1.2.3/ghost-serve_1.2.3_linux_x64.tar.gz`,
    sha256: HASH.other,
  });
  assert.deepEqual(manifests(released(more), app), manifests(released(madeUp()), app));
});

/** A list with one thing in it changed. */
function changed(change) {
  const list = madeUp();
  change(list.release, list);
  return list;
}
const ofKind = (release, kind) => release.downloads.find((download) => download.kind === kind);

test("a list that cannot be trusted is refused, with the reason", () => {
  const refused = [
    [{ release: null }, /names no release/u],
    [{}, /names no release/u],
    [changed((release) => release.downloads.shift()), /one macos_universal_dmg, found 0/u],
    [changed((release) => release.downloads.splice(2, 1)), /one windows_arm64_nsis, found 0/u],
    [
      changed((release) => release.downloads.push(ofKind(release, "linux_x64_appimage"))),
      /one linux_x64_appimage, found 2/u,
    ],
    [
      changed((release) => {
        release.downloads = undefined;
      }),
      /found 0/u,
    ],
    [
      changed((release) => {
        release.channel = "staging";
      }),
      /stable release is offered, not staging/u,
    ],
    [madeUp("1.2"), /three plain numbers, not "1\.2"/u],
    [madeUp("1.2.3-rc.1"), /three plain numbers/u],
    [
      changed((release) => {
        release.pub_date = "yesterday";
      }),
      /"yesterday" is not the date/u,
    ],
    // The site's own links count a download, and the updater's address is an older name's.
    ...[
      "https://onghost.dev/get/macos_universal_dmg",
      "https://github.com/itscool2b/auracode/releases/download/v1.2.3/Ghost_1.2.3_universal.dmg",
      "https://github.com/itscool2b/ghostADE/releases/latest/download/Ghost_1.2.3_universal.dmg",
      "https://github.com/itscool2b/ghostADE/releases/download/v1.2.2/Ghost_1.2.3_universal.dmg",
      "http://github.com/itscool2b/ghostADE/releases/download/v1.2.3/Ghost_1.2.3_universal.dmg",
    ].map((url) => [
      changed((release) => {
        ofKind(release, "macos_universal_dmg").url = url;
      }),
      /at an address that is not the release's/u,
    ]),
    ...["Ghost_1.2.2_x64-setup.exe", "Ghost.exe", 'Ghost_1.2.3".exe', "1.2.3/1.2.3.exe", null].map(
      (file) => [
        changed((release) => {
          ofKind(release, "windows_x64_nsis").file = file;
        }),
        /is not a file of version 1\.2\.3/u,
      ],
    ),
    ...["", "abc", HASH.mac.toUpperCase(), `${HASH.mac}0`, undefined].map((sha256) => [
      changed((release) => {
        ofKind(release, "macos_universal_dmg").sha256 = sha256;
      }),
      /universal\.dmg has no SHA-256/u,
    ]),
  ];
  for (const [list, reason] of refused) {
    assert.throws(() => released(list), reason, JSON.stringify(list).slice(0, 300));
  }
});

test("a hash the release's own SHA256SUMS does not have is refused", () => {
  const published = madeUpSums();
  assert.equal(released(madeUp(), sums(published)).version, "1.2.3");
  const other = published.replace(HASH.linux, () => HASH.other);
  assert.throws(() => released(madeUp(), sums(other)), /AppImage has another SHA-256/u);
  const gone = published.replace(/.*x64-setup\.exe\n/u, "");
  assert.throws(() => released(madeUp(), sums(gone)), /x64-setup\.exe has another SHA-256/u);
  assert.throws(() => sums("<html>Not found</html>"), /a line that is not a hash and a file/u);
});

test("a macOS that Homebrew has no name for here is refused, never guessed", () => {
  const conf = JSON.parse(read(TAURI));
  conf.bundle.macOS.minimumSystemVersion = "99.0";
  assert.throws(() => described(conf), /macOS 99\.0/u);
});

test("the files in the repository are the ones of the release it lists", () => {
  const files = manifestsOf(root);
  assert.deepEqual([...files.keys()], FILES);
  for (const [path, text] of files) {
    assert.ok(
      existsSync(join(root, path)) && read(path) === text,
      `${path} is not what the last release and the app's description make of it. Publish writes it; after a warning there, or a change to ${GENERATOR} or ${TAURI}, run: node ${GENERATOR}`,
    );
    assert.match(text, /[^\n]\n$/u, `${path} ends with one line break`);
    assert.doesNotMatch(text, /[ \t\r]$/mu, `${path} has nothing at the end of a line`);
    assert.doesNotMatch(text, /\/get\/|auracode\/releases/u, `${path} has the release's addresses`);
  }
});

test("what the scripts for Scoop count on is what Ghost's setup does", () => {
  const conf = JSON.parse(read(TAURI));
  // The setup's name in Windows' list of apps, the program's, and one person's own folder.
  assert.equal(conf.productName, "Ghost");
  assert.equal(conf.mainBinaryName, "ghost");
  assert.equal(conf.bundle.windows.nsis.installMode, "currentUser");
  const hooks = read("apps/desktop/src-tauri/windows/hooks.nsh");
  assert.match(hooks, /"\/KEEPDATA"/u, "the uninstaller still knows /KEEPDATA");
});

const shell = ["pwsh", "powershell"].find(
  (name) => spawnSync(name, ["-NoProfile", "-Command", "exit 0"]).status === 0,
);

/** What stands in for everything Scoop's scripts would touch, and runs them case by case. */
const STAGE = String.raw`
param([string] $File)
$ErrorActionPreference = 'Continue'
$given = Get-Content -LiteralPath $File -Raw | ConvertFrom-Json
$folder = 'C:\Users\Some One\AppData\Local\Ghost'
function Say($text) { [void] $script:did.Add($text) }
function Get-ItemProperty { param($Path, $ErrorAction)
  if ($Path -ne 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Ghost') { throw "reads $Path" }
  if ($case.installed) {
    [pscustomobject]@{
      DisplayVersion = $case.installed
      InstallLocation = '"' + $folder + '"'
      UninstallString = '"' + $folder + '\uninstall.exe"'
    }
  }
}
function Get-Process { param($Name, $ErrorAction)
  if ($Name -ne 'ghost') { throw "looks for $Name" }
  [pscustomobject]@{ Path = 'D:\another\ghost.exe' }
  if ($case.open) { [pscustomobject]@{ Path = "$folder\ghost.exe" } }
}
function Test-Path { param($LiteralPath) $script:there -and $LiteralPath -like "$folder\*" }
function Remove-Item { param($LiteralPath) Say "remove $LiteralPath" }
function Start-Process { param($FilePath, $ArgumentList, [switch] $Wait, [switch] $PassThru)
  if (!$Wait) { throw 'does not wait' }
  Say "run $FilePath $ArgumentList"
  if ($FilePath -like '*uninstall.exe') { $script:there = $case.stuck }
  if ($PassThru -and !$case.blocked) { [pscustomobject]@{ ExitCode = [int] $case.code } }
}
function info($text) { Say "info $text" }
function warn($text) { Say "warn $text" }
function abort($text) { Say "abort $text"; throw 'Scoop stops here' }
$fname = 'Ghost_1.2.3_x64-setup.exe'
$version = '1.2.3'
$dir = 'C:\scoop here\apps\ghost-ade\1.2.3'
foreach ($case in $given.cases) {
  $did = New-Object System.Collections.ArrayList
  $there = $null -ne $case.installed
  $stopped = $false
  $cmd = $case.cmd
  $purge = $case.purge
  $global = $case.global
  try {
    Invoke-Command ([scriptblock]::Create(($given.script -join [Environment]::NewLine)))
  } catch {
    $stopped = "$_"
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress @{ did = $did; stopped = $stopped }))
}
`;

/** What one of the manifest's scripts does in each case, and whether it stopped Scoop. */
function run(name, cases) {
  const manifest = JSON.parse(manifests(released(madeUp()), app).get("bucket/ghost-ade.json"));
  const script = manifest[name].script ?? manifest[name];
  const folder = mkdtempSync(join(tmpdir(), "ghost-scoop-"));
  try {
    writeFileSync(join(folder, "stage.ps1"), STAGE);
    writeFileSync(join(folder, "given.json"), JSON.stringify({ script, cases }));
    const file = ["-File", join(folder, "stage.ps1"), join(folder, "given.json")];
    const ran = spawnSync(
      shell,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...file],
      { encoding: "utf8" },
    );
    assert.equal(ran.stderr.trim(), "", ran.stdout);
    const answers = ran.stdout.trim().split(/\r?\n/u);
    assert.equal(answers.length, cases.length, ran.stdout);
    return answers.map((line) => JSON.parse(line));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Each case beside what it has to do. */
function expects(name, given, cases) {
  const answers = run(
    name,
    cases.map(([one]) => ({ ...given, ...one })),
  );
  cases.forEach(([one, did, stopped = false], at) => {
    assert.deepEqual(answers[at], { did, stopped }, JSON.stringify(one));
  });
}

const SETUP = "C:\\scoop here\\apps\\ghost-ade\\1.2.3\\Ghost_1.2.3_x64-setup.exe";
const UNINSTALLER = "C:\\Users\\Some One\\AppData\\Local\\Ghost\\uninstall.exe";
const STOPPED = "Scoop stops here";
// GitHub's machines all have one: without it these would be left out there without a word.
const skip = shell || process.env.CI ? false : "there is no PowerShell here";

test("Scoop runs Ghost's own setup, and never over a Ghost that is open or newer", { skip }, () => {
  const removed = `remove ${SETUP}`;
  const installs = [`run ${SETUP} /S`, removed];
  const here = (version) => [`info Ghost ${version} is here already.`, removed];
  const failed = (code) => [
    `run ${SETUP} /S`,
    `abort Ghost was not installed. The code of its setup: ${code}.`,
  ];
  const left =
    "warn Ghost is open, so it was left as it is. It updates itself: press Update in its window.";
  expects("installer", { cmd: "install" }, [
    // A computer without Ghost, and an older one that is closed.
    [{}, installs],
    [{ installed: "1.2.2" }, installs],
    // It updated itself before Scoop did. Versions are numbers: 1.10 is newer than 1.2.
    [{ installed: "1.2.3" }, here("1.2.3")],
    [{ installed: "1.2.3", open: true }, here("1.2.3")],
    [{ installed: "1.10.0", open: true }, here("1.10.0")],
    [{ installed: "0.99.0" }, installs],
    // Open and older: left alone, and Scoop goes on with whatever else it updates.
    [{ installed: "1.2.2", open: true }, [left, removed]],
    // A setup that fails, and one that something on the computer does not let start.
    [{ code: 2 }, failed("2"), STOPPED],
    [{ blocked: true }, failed(""), STOPPED],
  ]);
});

test("Scoop takes Ghost out by its own uninstaller, and only when asked to", { skip }, () => {
  const keeps = `run ${UNINSTALLER} /S /KEEPDATA`;
  const open = "abort Ghost is open. Quit it, then run this again.";
  const stuck = "abort Ghost could not be removed. Uninstall it in Windows' settings.";
  expects("uninstaller", { cmd: "uninstall", installed: "1.2.3", stuck: false }, [
    [{}, [keeps]],
    [{ purge: true }, [`run ${UNINSTALLER} /S`]],
    [{ open: true }, [open], STOPPED],
    // An update runs the uninstaller of the manifest from before.
    [{ cmd: "update" }, []],
    [{ cmd: "update", open: true }, []],
    // Somebody took it out in Windows' settings before.
    [{ installed: null }, []],
    [{ stuck: true }, [keeps, stuck], STOPPED],
  ]);
});

test("Scoop does not install Ghost for everybody at once", { skip }, () => {
  const refused = "abort Ghost is installed for one person. Install it without --global.";
  expects("pre_install", { cmd: "install" }, [
    [{ global: false }, []],
    [{ global: true }, [refused], STOPPED],
  ]);
});

/** The commands of one step of a workflow, as the runner gives them to the shell. */
function step(workflow, name) {
  const found = new RegExp(`\\n {6}- name: ${name}\\n {8}run: \\|\\n((?: {10}.*\\n|\\n)+)`, "u");
  const body = found.exec(workflow)?.[1];
  assert.ok(body, `no step named ${name}`);
  return body.replace(/^ {10}/gmu, "");
}

/**
 * A repository like this one, as far as the step sees it, that lists the release before; and the
 * runner's folder with the release that has just gone out.
 */
function published(t, { generator = read(GENERATOR), sumsText = madeUpSums() } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "ghost-publish-"));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 5 }));
  const write = (path, text) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  };
  const list = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const origin = join(folder, "origin.git").replaceAll("\\", "/");
  const env = {
    ...process.env,
    RUNNER_TEMP: join(folder, "runner").replaceAll("\\", "/"),
    GITHUB_REPOSITORY: "example/ghost",
    GH_TOKEN: "made-up",
    VERSION: "1.2.3",
    HOME: folder,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(folder, "gitconfig"),
  };
  // What the step sends to GitHub goes to a repository in this folder, and nothing here has to
  // survive a power cut: on a busy disk that waiting is most of what these tests would take.
  write(
    "gitconfig",
    `[url "${origin}"]\n\tinsteadOf = https://x-access-token:made-up@github.com/example/ghost.git\n[user]\n\tname = Somebody\n\temail = somebody@example.invalid\n[core]\n\tautocrlf = false\n\tfsync = none\n`,
  );
  const git = (...args) => {
    const ran = spawnSync("git", args, { cwd: join(folder, "work"), env, encoding: "utf8" });
    assert.equal(ran.status, 0, `git ${args.join(" ")}: ${ran.stderr}`);
    return ran.stdout.trim();
  };
  write(`work/${CATALOGUE}`, list(madeUp("1.2.2")));
  write(`work/${TAURI}`, read(TAURI));
  write("work/unrelated.txt", "Stays as it is.\n");
  const conf = described(JSON.parse(read(TAURI)));
  for (const [path, text] of manifests(released(madeUp("1.2.2")), conf)) {
    write(`work/${path}`, text);
  }
  if (generator !== null) write(`work/${GENERATOR}`, generator);
  write("runner/stage/downloads.json", list(madeUp()));
  write("work/apps/web/public/install.sh", "#!/bin/sh\n");
  write(
    "runner/stage/SHA256SUMS",
    sumsText +
      [
        `${HASH.other}  ghost-serve_1.2.3_linux_x64.tar.gz`,
        `${HASH.other}  ghost-serve_1.2.3_linux_arm64.tar.gz`,
        "",
      ].join("\n"),
  );
  spawnSync("git", ["init", "-q", "--bare", "-b", "main", origin], { env });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "Before");
  git("push", "-q", origin, "main");
  write(
    "step.sh",
    step(read(".github/workflows/publish.yml"), "Point the download page at this version"),
  );
  return {
    folder,
    env,
    git,
    /** Runs the step as GitHub does: `shell: bash`. */
    run(more = {}) {
      const script = join(folder, "step.sh").replaceAll("\\", "/");
      return spawnSync(bash, ["--noprofile", "--norc", "-eo", "pipefail", script], {
        cwd: join(folder, "work"),
        env: { ...env, ...more },
        encoding: "utf8",
      });
    },
    /** What main holds afterwards: the commits since, and the files the last one changed. */
    main() {
      const there = (...args) => git("--git-dir", origin, ...args);
      const log = there("log", "--format=%s", "main").split("\n");
      const files = there("diff", "--name-only", "main~1", "main").split("\n").sort();
      return { log, files, file: (path) => there("show", `main:${path}`) };
    },
  };
}

// A PowerShell session can resolve bash.exe to the WSL launcher. That shell cannot
// open the Windows path to step.sh or use Git for Windows' test repository.
function workflowShell() {
  if (process.platform === "win32") {
    const git = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
    if (git.status === 0) {
      const shell = join(git.stdout.trim(), "..", "..", "..", "bin", "bash.exe");
      if (existsSync(shell)) return shell;
    }
  }
  return "bash";
}

const bash = workflowShell();
const available = spawnSync(bash, ["-c", "command -v timeout"]).status === 0;
const inBash = { skip: available || process.env.CI ? false : "there is no bash here" };

test("Publish puts them into the commit that points the page at the release", inBash, (t) => {
  const repository = published(t);
  const first = repository.run();
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stdout, /::warning::/u);
  const { log, files, file } = repository.main();
  assert.deepEqual(log, ["Download page: version 1.2.3", "Before"]);
  assert.deepEqual(files, [...FILES, CATALOGUE, SERVER_CATALOGUE].sort());
  assert.equal(
    file(SERVER_CATALOGUE),
    [
      `${HASH.other}  ghost-serve_1.2.3_linux_x64.tar.gz`,
      `${HASH.other}  ghost-serve_1.2.3_linux_arm64.tar.gz`,
    ].join("\n"),
  );
  assert.equal(JSON.parse(file(CATALOGUE)).release.version, "1.2.3");
  assert.equal(
    file("packaging/winget/Ghost.GhostADE.yaml").includes("PackageVersion: 1.2.3"),
    true,
  );
  assert.match(file("Casks/ghost-ade.rb"), new RegExp(`version "1\\.2\\.3"[^]+${HASH.linux}`, "u"));
  assert.match(file("bucket/ghost-ade.json"), new RegExp(HASH.windows, "u"));

  // Started again, as after a later step failed: nothing is new and nothing is sent.
  const again = repository.run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /already lists 1\.2\.3/u);
  assert.deepEqual(repository.main().log, log);
});

test("a release that is out never fails for the package managers' files", inBash, (t) => {
  const hangs = mkdtempSync(join(tmpdir(), "ghost-timeout-"));
  t.after(() => rmSync(hangs, { recursive: true, force: true }));
  // Simulate the timeout exit code inside bash. Git Bash can prepend its own
  // timeout to PATH on startup, before a simulated executable on Windows.
  const timeout = join(hangs, "timeout.bash").replaceAll("\\", "/");
  writeFileSync(timeout, "timeout() { return 124; }\n");
  const cases = {
    "a generator that is broken": [{ generator: "this is not JavaScript" }],
    "a generator that is not there": [{ generator: null }],
    "a generator that writes some files and then fails": [
      {
        generator: `import { writeFileSync } from "node:fs";
writeFileSync("Casks/ghost-ade.rb", "half a file");
throw new Error("the disk is full");`,
      },
    ],
    "hashes that are not the release's": [
      { sumsText: madeUpSums().replace(HASH.mac, () => HASH.other) },
    ],
    "a generator that hangs": [{}, { BASH_ENV: timeout }],
  };
  for (const [name, [given, env]] of Object.entries(cases)) {
    const repository = published(t, given);
    const ran = repository.run(env);
    assert.equal(ran.status, 0, `${name}: ${ran.stderr}`);
    assert.match(ran.stdout, /^::warning::.+still offer the version before 1\.2\.3\./mu, name);
    const { log, files, file } = repository.main();
    assert.deepEqual(log, ["Download page: version 1.2.3", "Before"], name);
    assert.deepEqual(
      files,
      [CATALOGUE, SERVER_CATALOGUE],
      `${name}: the page is updated and nothing else`,
    );
    assert.match(file("Casks/ghost-ade.rb"), /version "1\.2\.2"/u, name);
  }
});

test("a person can mend it afterwards with the one command the warning names", inBash, (t) => {
  const repository = published(t, { generator: null });
  assert.equal(repository.run().status, 0);
  const work = join(repository.folder, "work");
  cpSync(join(root, GENERATOR), join(work, GENERATOR));
  const ran = spawnSync("node", [GENERATOR], { cwd: work, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  const expected = manifests(released(madeUp()), described(JSON.parse(read(TAURI))));
  for (const [path, text] of expected) {
    assert.equal(readFileSync(join(work, path), "utf8"), text, path);
  }

  // A list it refuses leaves every file as it was, and says why in one line.
  writeFileSync(join(work, CATALOGUE), JSON.stringify(madeUp("1.3.0-rc.1")));
  const refused = spawnSync("node", [GENERATOR], { cwd: work, encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^The package managers' files were not written\. The version.+\n$/u);
  for (const [path, text] of expected) {
    assert.equal(readFileSync(join(work, path), "utf8"), text, path);
  }
  assert.equal(spawnSync("node", [GENERATOR, "--sum"], { cwd: work }).status, 2);
});
