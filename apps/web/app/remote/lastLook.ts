import type { Look } from "./storage";

/**
 * The look of the computer the page opens with, kept where the next opening finds it before
 * anything is drawn. The pairings themselves (storage.ts) take a moment to read, and until then a
 * dark computer's page stood white.
 */
const LAST_LOOK = "ghost-remote-look";

/**
 * The page's first words, before what it shows: they put that look on the root, which is light
 * without one. The build hashes it into the static CSP (scripts/headers.mjs).
 */
export const LOOK_SCRIPT = `(function(){try{var l=JSON.parse(localStorage.getItem(${JSON.stringify(LAST_LOOK)})),a=l&&l.appearance;if(a==="dark"||a==="system"&&matchMedia("(prefers-color-scheme: dark)").matches)document.documentElement.dataset.theme="dark"}catch(e){}})();`;

/** Keeps the look for the next opening; with none, the next one is Ghost's own. */
export function keepLook(look: Look | null): void {
  try {
    if (look) localStorage.setItem(LAST_LOOK, JSON.stringify(look));
    else localStorage.removeItem(LAST_LOOK);
  } catch {
    // A browser that keeps nothing opens in Ghost's own look and changes once the computer is known.
  }
}

/** What was kept, as it was found: whoever wears it reads it by `lookOf` (client.ts). */
export function keptLook(): unknown {
  try {
    return JSON.parse(localStorage.getItem(LAST_LOOK) ?? "null");
  } catch {
    return null;
  }
}
