import type { Look } from "./storage";

/**
 * The look of the computer the page opens with, kept where the next opening finds it before
 * anything is drawn. The pairings themselves (storage.ts) take a moment to read, and until then a
 * dark computer's page stood white.
 */
const LAST_LOOK = "ghost-remote-look";

/**
 * The page's first words, before what it shows: they put that look on the root, which follows the
 * phone without one. In Ghost's own window it is the window's look (bridge.ts), and the root says
 * where the page is. The build hashes it into the static CSP (scripts/headers.mjs).
 */
export const LOOK_SCRIPT = `(function(){try{var g=window.ghostWindow,l;if(g)document.documentElement.dataset.around="ghost";l=g?{appearance:g.look}:JSON.parse(localStorage.getItem(${JSON.stringify(LAST_LOOK)})),a=l&&l.appearance;if(a==="light"||a==="dark")document.documentElement.dataset.theme=a}catch(e){}})();`;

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
