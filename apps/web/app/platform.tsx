import { type ReactNode, useEffect, useState } from "react";
import catalog from "#release-catalog";

/**
 * Whether installers are published. Until they are, nothing names the visitor's system: "Download
 * for Windows" would promise a file the download page cannot give yet.
 */
export const PUBLISHED = catalog.release !== null;

const SYSTEMS = ["Windows", "macOS", "Linux"] as const;
export type Platform = (typeof SYSTEMS)[number];

/**
 * The visitor's desktop system, once the page runs, so a Download can name it. The boot script has
 * written it on the root (enhance.tsx). Null on the server, before the page runs, and on phones and
 * tablets, which Ghost does not run on.
 */
export function usePlatform(): Platform | null {
  const [platform, setPlatform] = useState<Platform | null>(null);
  useEffect(() => {
    const { system } = document.documentElement.dataset;
    setPlatform(SYSTEMS.find((name) => name === system) ?? null);
  }, []);
  return PUBLISHED ? platform : null;
}

/**
 * Words that name the visitor's system. The printed page has them for each system and for none, and
 * shows those for the one the boot script found (base.css): a button has its words and its width in
 * the first frame and keeps them. Once the page runs the others are gone.
 */
export function ForSystem({ children }: { children: (platform: Platform | null) => ReactNode }) {
  const platform = usePlatform();
  if (!PUBLISHED) return children(null);
  const printed = platform ? [platform] : [null, ...SYSTEMS];
  return printed.map((system) => (
    <span className="for-system" data-for={system ?? "all"} key={system ?? "all"}>
      {children(system)}
    </span>
  ));
}
