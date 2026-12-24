import type { CSSProperties } from "react";
import catalog from "#release-catalog";
import { counted } from "../counted";
import type { Platform } from "../platform";
import type { ArtifactKind } from "../release-types";
import { Arrow, Disclosure } from "../ui";
import { DownloadAction, SystemGlyph } from "./Hero";
import { Sky } from "./Sky";
import { AGENTS, AgentTile } from "./Sprite";
import { Perch } from "./Thread";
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

const at = (style: Record<`--${string}`, number>) => style as CSSProperties;

/** The agents on the face of a clock, a minute at every tick, going round the statement. */
function Ring() {
  return (
    <span className="ring" aria-hidden="true">
      <svg className="ring-dial" viewBox="0 0 740 740" aria-hidden="true" focusable="false">
        <circle
          cx="370"
          cy="370"
          r="370"
          pathLength={600}
          strokeWidth="10"
          strokeDasharray="0.8 9.2"
        />
      </svg>
      <span className="ring-wheel">
        {AGENTS.map((agent, i) => (
          <span className="ring-arm" key={agent} style={at({ "--i": i })}>
            <span className="ring-reach">
              <span className="ring-mark">
                <AgentTile agent={agent} />
              </span>
            </span>
          </span>
        ))}
      </span>
    </span>
  );
}

/** How deep each ghost along the foot stands in the cloud, in hundredths of its height. */
const DEPTHS = [34, 12, 40, 22, 6, 30, 14, 38, 10, 26, 36, 8, 32, 16, 28];

function Crowd() {
  const middle = (DEPTHS.length - 1) / 2;
  return (
    <div className="crowd" aria-hidden="true">
      {DEPTHS.map((depth, i) => (
        <span
          className="crowd-ghost"
          // biome-ignore lint/suspicious/noArrayIndexKey: a ghost's place in a fixed row is its identity
          key={i}
          data-left={i > middle ? "" : undefined}
          style={at({ "--i": i, "--h": depth, "--from": Math.abs(i - middle) })}
        >
          <svg viewBox="0 0 1092 1000" aria-hidden="true" focusable="false">
            <use href="#ghost-mark" />
          </svg>
        </span>
      ))}
    </div>
  );
}

/**
 * The close: the sky again, the agents gathered round the statement, one button, and every
 * installer under it. A link to #download opens those too when it leads inside them (ui.tsx).
 */
export function Close() {
  const release = catalog.release;
  return (
    <section className="close" id="download" aria-labelledby="close-title" data-zone="">
      <div className="close-sky">
        <Sky name="close" />
        <Crowd />
        <div className="close-ring">
          <Ring />
          <Perch className="close-ghost" />
          <h2 id="close-title" className="title" data-reveal="words">
            <Words text="Bring your agents together." />
          </h2>
          <p className="lead">Free and MIT licensed for Windows, macOS and Linux.</p>
          <div className="close-actions">
            <DownloadAction />
          </div>
        </div>
      </div>
      <div className="wrap">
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
