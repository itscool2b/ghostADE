import { useRef } from "react";
import catalog from "#release-catalog";
import { counted } from "../counted";
import type { Platform } from "../platform";
import type { ArtifactKind } from "../release-types";
import { Arrow, Disclosure } from "../ui";
import { Crowd } from "./Crowd";
import { DownloadAction, SystemGlyph } from "./Hero";
import { Words } from "./Words";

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

/**
 * The close: a crowd of ghosts coming up over the horizon of a field of their own blue, and on it
 * the statement, one button, and every installer. The page's foot goes on from there on the same
 * field (footer.tsx). A link to #download opens the installers when it leads inside them (ui.tsx).
 */
export function Close() {
  const release = catalog.release;
  const action = useRef<HTMLDivElement>(null);
  return (
    <section className="close" id="download" aria-labelledby="close-title">
      <div className="close-field">
        <Crowd call={action} />
        <div className="wrap close-copy">
          <h2 id="close-title" className="title close-title" data-reveal="words">
            <span className="close-line">
              <Words text="Bring your" />
            </span>{" "}
            <span className="close-line">
              <Words text="agents together." from={2} />
            </span>
          </h2>
          <p className="lead">Free and MIT licensed for Windows, macOS and Linux.</p>
          <div className="close-actions" ref={action}>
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
      </div>
    </section>
  );
}
