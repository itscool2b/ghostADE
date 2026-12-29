import catalog from "#release-catalog";
import { counted } from "../counted";
import type { Platform } from "../platform";
import type { ArtifactKind } from "../release-types";
import { Arrow, Disclosure } from "../ui";
import { DownloadAction, SystemGlyph } from "./Hero";

/** In the order the line names them. */
const SYSTEMS: readonly {
  name: Platform;
  kinds: readonly ArtifactKind[];
  /** What it needs, before a release says so itself. */
  needs: string;
}[] = [
  {
    name: "Windows",
    kinds: ["windows_x64_nsis", "windows_arm64_nsis"],
    needs: "Windows 10 or newer, on x64 and ARM64",
  },
  {
    name: "macOS",
    kinds: ["macos_universal_dmg"],
    needs: "macOS 13.3 or newer, on Apple silicon and Intel",
  },
  {
    name: "Linux",
    kinds: ["linux_x64_appimage", "linux_x64_deb", "linux_x64_rpm"],
    needs: "x64: Ubuntu 22.04, Debian 12, Fedora 36 or newer",
  },
];

export function Close() {
  const release = catalog.release;
  return (
    <section className="close" id="download" aria-labelledby="close-title">
      <div className="wrap close-copy" data-reveal="rise">
        <h2 className="title" id="close-title">
          Bring your agents to Ghost
        </h2>
        <p className="lead">Free and open source for Windows, macOS and Linux.</p>
        <div className="close-actions">
          <DownloadAction />
        </div>
        <Disclosure className="expand" summary="All installers">
          <ul className="systems">
            {SYSTEMS.map((system) => {
              const downloads = (release?.downloads ?? []).filter((download) =>
                system.kinds.includes(download.kind),
              );
              return (
                <li key={system.name} className="system">
                  <SystemGlyph platform={system.name} />
                  <h3 className="heading">{system.name}</h3>
                  <p>{downloads[0]?.requirements ?? system.needs}</p>
                  <div className="system-files">
                    {downloads.length > 0 ? (
                      downloads.map((download) => (
                        <a
                          key={download.kind}
                          className="btn btn-quiet"
                          href={counted(download.url)}
                          rel="nofollow"
                          aria-label={`Download ${download.label}`}
                        >
                          {download.label.split(" · ").at(-1)}
                        </a>
                      ))
                    ) : (
                      <a className="btn btn-quiet" href="/download">
                        Download page
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="systems-more">
            {release ? <span>Version {release.version}</span> : null}
            <a className="text-link" href="/download">
              Checksums and release notes <Arrow />
            </a>
          </p>
        </Disclosure>
      </div>
    </section>
  );
}
