import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import catalog from "#release-catalog";
import { counted } from "../counted";
import { InstallArt } from "../pages/install-art";
import { Part, Row, Ticks } from "../pages/parts";
import { ForSystem, type Platform, usePlatform } from "../platform";
import { REPOSITORY } from "../repo";
import { Arrow, Disclosure, SectionLink } from "../ui";
import { SystemGlyph } from "./Hero";
import { Roost } from "./Roost";
import { Perch } from "./Thread";

const PLATFORMS = [
  {
    name: "Windows",
    architectures: "x64 and ARM64",
    format: "NSIS installer",
    requirements: "Windows 10 or newer, with Microsoft Edge WebView2",
  },
  {
    name: "macOS",
    architectures: "Apple silicon and Intel",
    format: "Universal DMG",
    requirements: "macOS 13.3 or newer",
  },
  {
    name: "Linux",
    architectures: "x64",
    format: "deb, rpm and AppImage",
    requirements:
      "glibc 2.35 or newer and WebKitGTK 4.1: Ubuntu 22.04, Debian 12, Fedora 36 or newer",
  },
] as const;

/** Short names fit alongside the file format and size on a phone. */
const SHORT: Partial<Record<string, string>> = {
  macos_universal_dmg: "Universal",
  linux_x64_rpm: "Fedora and RPM",
  linux_x64_server: "Server x64",
  linux_arm64_server: "Server ARM64",
};

interface Installer {
  readonly kind: string;
  readonly label: string;
  readonly file: string;
  readonly url: string;
  readonly bytes: number;
}
/** "22 December 2026", the same wherever the page is made. */
const day = (published: string) =>
  new Date(`${published.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/** What kind of file it is, and how large. An AppImage has said what it is in its name. */
const facts = ({ file, bytes }: Installer) => {
  const kind = file.endsWith(".tar.gz") ? "tar.gz" : (file.split(".").pop() ?? "");
  return `${kind === "AppImage" ? "x64" : kind.toUpperCase()}, ${(bytes / 1024 / 1024).toFixed(1)} MiB`;
};

/** The installer that is right for most who come with a system, and for Windows on ARM. */
const FIRST: Record<Platform, string> = {
  Windows: "windows_x64_nsis",
  macOS: "macos_universal_dmg",
  Linux: "linux_x64_appimage",
};

/** Whether the visitor's Windows runs on ARM. Its browsers say so only when they are asked. */
function useArm(platform: Platform | null): boolean {
  const [arm, setArm] = useState(false);
  useEffect(() => {
    if (platform !== "Windows" || document.documentElement.dataset.system !== "Windows") return;
    const { userAgentData } = navigator as Navigator & {
      userAgentData?: {
        getHighEntropyValues?(hints: readonly string[]): Promise<{ architecture?: string }>;
      };
    };
    userAgentData
      ?.getHighEntropyValues?.(["architecture"])
      .then(({ architecture }) => setArm(architecture === "arm"))
      .catch(() => {});
  }, [platform]);
  return arm;
}

/**
 * The page's one filled button: the visitor's own installer. Where their system is not known, and on
 * a phone, it leads to all of them. It takes the same room either way.
 */
function Own({
  platform,
  onTake,
  version,
}: {
  platform: Platform | null;
  onTake: () => void;
  version?: string;
}) {
  const arm = useArm(platform);
  const kind = platform === "Windows" && arm ? "windows_arm64_nsis" : platform && FIRST[platform];
  const own = catalog.release?.downloads.find((download) => download.kind === kind);
  return (
    <div className="page-act">
      {own && platform ? (
        <a
          className="btn btn-primary btn-lg"
          href={counted(own.url)}
          rel="nofollow"
          onClick={onTake}
        >
          <SystemGlyph platform={platform} />
          Download for {platform}
        </a>
      ) : (
        <SectionLink className="btn btn-primary btn-lg" href="#installers">
          Choose your installer
        </SectionLink>
      )}
      <p className="note">
        {version ? `Version ${version}` : null}
        {own
          ? `${version ? " · " : ""}${own.label.split(" · ")[1]}, ${facts(own)}`
          : !version && "For Windows, macOS and Linux."}
      </p>
    </div>
  );
}

/**
 * The system the ghost sits on: the visitor's own, or the one the hand, the keyboard or the address
 * (/download#linux) is on. It goes home once the hand has left.
 */
function useChosen(platform: string | null) {
  const { hash } = useLocation();
  const [pointed, setPointed] = useState<number | null>(null);
  useEffect(() => {
    const linked = PLATFORMS.findIndex(({ name }) => `#${name.toLowerCase()}` === hash);
    if (linked >= 0) setPointed(linked);
  }, [hash]);
  const own = PLATFORMS.findIndex(({ name }) => name === platform);
  return [pointed ?? Math.max(own, 0), setPointed] as const;
}

/** How to install it on each system. The advice follows what was checked for this release. */
function Steps({
  downloads,
  windowsSigned,
  macosNotarized,
}: {
  downloads: readonly Installer[];
  windowsSigned: boolean;
  macosNotarized: boolean;
}) {
  const file = (kind: string) => downloads.find((download) => download.kind === kind)?.file;
  return (
    <ul className="page-rows">
      <Row mark={<SystemGlyph platform="Windows" />} title="Windows">
        {windowsSigned ? (
          <p>
            Both installers are digitally signed. To check the signature, right-click the installer
            and open Properties, then Digital Signatures. If Windows reports an invalid signature,
            stop and download the installer again.
          </p>
        ) : (
          <p>
            SmartScreen says "Windows protected your PC". Choose More info, then Run anyway. Where
            Smart App Control is on, it may block the installer outright; do not turn it off for
            Ghost.
          </p>
        )}
      </Row>
      <Row mark={<SystemGlyph platform="macOS" />} title="macOS">
        {macosNotarized ? (
          <p>
            Open the disk image and drag Ghost into Applications. Apple has notarized the app and
            disk image.
          </p>
        ) : (
          <p>
            The first time you open Ghost, macOS refuses. Open System Settings, then Privacy &amp;
            Security, and choose Open Anyway beside the message about Ghost.
          </p>
        )}
      </Row>
      <Row mark={<SystemGlyph platform="Linux" />} title="Linux">
        <dl className="page-commands">
          <div>
            <dt>On Debian and Ubuntu</dt>
            <dd>
              <code>sudo apt install ./{file("linux_x64_deb")}</code>
            </dd>
          </div>
          <div>
            <dt>On Fedora</dt>
            <dd>
              <code>sudo dnf install ./{file("linux_x64_rpm")}</code>
            </dd>
          </div>
          <div>
            <dt>Anywhere else, then run it</dt>
            <dd>
              <code>chmod +x {file("linux_x64_appimage")}</code>
            </dd>
          </div>
        </dl>
      </Row>
    </ul>
  );
}

function Downloads({
  files,
  format,
  take,
}: {
  files: readonly (Installer & { readonly requirements: string; readonly sha256: string })[];
  format: string;
  take: () => void;
}) {
  return (
    <>
      <ul className="installer-files">
        {files.map((download) => (
          <li className="installer" key={download.kind}>
            <a
              href={counted(download.url)}
              rel="nofollow"
              aria-label={`Download ${download.label}`}
              aria-describedby={`size-${download.kind}`}
              onClick={take}
            >
              <strong>
                {SHORT[download.kind] ??
                  (download.label.split(" · ").slice(1).join(" · ") || format)}
              </strong>
              <span className="installer-facts" id={`size-${download.kind}`}>
                {facts(download)}
              </span>
              <Arrow direction="down" />
            </a>
          </li>
        ))}
      </ul>
      <Disclosure className="installer-more" summary="Requirements and SHA-256">
        <p>{files[0]?.requirements}.</p>
        <dl>
          {files.map(({ kind, file, sha256 }) => (
            <div key={kind}>
              <dt className="mono">{file}</dt>
              <dd>
                <code className="mono">{sha256}</code>
              </dd>
            </div>
          ))}
        </dl>
      </Disclosure>
    </>
  );
}

/** The same counted files, requirements and release details on both routes. Gate the ghost
 * and the installer animation together. Firefox keeps a closed disclosure's animation at time zero. */
export function useInstallers({ inline = false, visible = true } = {}) {
  const release = catalog.release;
  const platform = usePlatform();
  const [on, setOn] = useChosen(platform);
  // How many were taken: the ghost is glad of each.
  const [taken, setTaken] = useState(0);
  const take = () => setTaken((count) => count + 1);
  // Older catalogs lack one or both platform checks.
  const updates = release?.signed === true;
  const windowsSigned = release?.windows_signed === true;
  const macosNotarized = release?.macos_notarized === true;
  const warned = release !== null && release.publisher_signed !== true;
  const deb = release?.downloads.find(({ kind }) => kind === "linux_x64_deb")?.file ?? "ghost.deb";
  const Heading = inline ? "h3" : "h2";
  const action = release ? (
    <ForSystem>
      {(platform) => (
        <Own platform={platform} onTake={take} version={inline ? release.version : undefined} />
      )}
    </ForSystem>
  ) : null;
  const status = (
    <>
      {release?.channel === "staging" ? (
        <p className="note page-status" role="status">
          Staging preview. These builds are for release qualification.
        </p>
      ) : null}
      {warned && !updates ? (
        <p className="note page-status" role="status">
          Preview build. These installers are unsigned and do not update themselves.
        </p>
      ) : null}
    </>
  );
  const servers = release?.downloads.filter(({ kind }) => kind.endsWith("_server")) ?? [];
  const choices = (
    <>
      <div className="installers" id="installers" onPointerLeave={() => setOn(null)}>
        {PLATFORMS.map((os, index) => {
          const files =
            release?.downloads.filter(
              (file) =>
                file.kind.startsWith(os.name.toLowerCase()) && !file.kind.endsWith("_server"),
            ) ?? [];
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: The ghost goes along with the hand; nothing depends on it.
            <section
              key={os.name}
              id={os.name.toLowerCase()}
              className="installer-group"
              data-on={visible && index === on ? "" : undefined}
              onPointerEnter={({ pointerType }) => {
                if (pointerType === "mouse") setOn(index);
              }}
              onFocus={() => setOn(index)}
            >
              <InstallArt platform={os.name} version={release?.version} deb={deb}>
                <Perch className="installer-ghost" empty={index !== on} />
              </InstallArt>
              <div className="installer-info">
                <Heading className="heading">
                  <SystemGlyph platform={os.name} />
                  {os.name}
                </Heading>
                <p className="installer-sub">{os.architectures}</p>
              </div>
              {files.length ? (
                <Downloads files={files} format={os.format} take={take} />
              ) : (
                <div className="installer">
                  <p className="installer-facts">
                    {os.requirements}. {os.format}.
                  </p>
                  <button type="button" className="btn btn-quiet" disabled>
                    Installer coming soon
                  </button>
                  <p>Not published. SHA-256 available with release.</p>
                </div>
              )}
            </section>
          );
        })}
        {visible ? <Roost on={on} glad={taken} /> : null}
      </div>
      {servers.length ? (
        <Part
          id="server"
          title="Ghost on a Linux server"
          lead={
            <p>
              Run chats without a desktop. Read the <a href="/install.sh">install script</a> and run
              it as your Linux user. Then start <code>ghost serve</code>. In another terminal, run{" "}
              <code>ghost serve pair</code>.
            </p>
          }
        >
          <Downloads files={servers} format="Server" take={take} />
        </Part>
      ) : null}
      {warned && release ? (
        <Part
          id="before-you-install"
          title="Before you install"
          lead={
            <>
              {updates ? (
                <Ticks
                  lines={[
                    windowsSigned
                      ? "Windows installers are signed."
                      : "Windows installers are unsigned.",
                    macosNotarized
                      ? "Apple has notarized the Mac app."
                      : "Apple has not notarized the Mac app.",
                    "Once installed, Ghost updates itself.",
                  ]}
                />
              ) : null}
              <p>
                {updates ? "Before installing, compare" : "Compare"} the file’s checksum with the
                value under Requirements and <span className="unbroken">SHA-256</span>
                {updates
                  ? ". Ghost verifies the signature of each subsequent update."
                  : " before installing. It is the only check these builds have."}
              </p>
              <p>
                Each installer is built from <a href={REPOSITORY}>the public source</a> by its own
                workflow.{" "}
                {updates
                  ? "Ghost shows Update when a new version is ready."
                  : "They do not update themselves: come back here for a newer one."}
              </p>
              <a className="text-link" href={release.checksums_url}>
                All SHA-256 checksums <Arrow direction="up-right" />
              </a>
            </>
          }
        >
          <Steps
            downloads={release.downloads}
            windowsSigned={windowsSigned}
            macosNotarized={macosNotarized}
          />
        </Part>
      ) : (
        <Part id="before-you-install" title="Before you install">
          <p>
            {release
              ? "Before installing, compare the file’s checksum with the value under Requirements and SHA-256. Ghost verifies the signature of each subsequent update."
              : "Installers, checksums, and versioned release notes will appear here together. There is no public download to verify yet."}
          </p>
          <p>
            Preview builds may be unsigned. Review the source and build provenance before running
            one. If your system blocks a build, stop and report the exact warning. Do not disable
            operating-system security protections.
          </p>
          {release ? (
            <a className="text-link" href={release.checksums_url}>
              All SHA-256 checksums <Arrow direction="up-right" />
            </a>
          ) : null}
        </Part>
      )}
      {release ? (
        <Part
          id="release-notes"
          title={`New in ${release.version}`}
          lead={
            <p>
              <time dateTime={release.pub_date}>{day(release.pub_date)}</time>
            </p>
          }
        >
          <p className="release-notes">{release.notes}</p>
          <SectionLink className="text-link" href="/#changelog">
            Every change <Arrow />
          </SectionLink>
        </Part>
      ) : null}
    </>
  );
  return { release, action, status, choices };
}
