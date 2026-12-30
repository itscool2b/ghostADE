// Build glue for the site's favicons and home-screen icons, drawn by packages/ui/scripts/icon.mts as
// the app's are. The link-preview picture is a picture of the app (public/og.jpg,
// scripts/product-images.mjs).
import type { Plugin } from "vite";
import {
  eyes,
  icon,
  inked,
  paint,
  plate,
  png,
  vector,
} from "../../../packages/ui/scripts/icon.mts";

/**
 * What Android puts in its status bar beside a notification of the remote page, and draws in a
 * colour of its own: the ghost in one, 24 points at four times their density.
 */
function badge() {
  const box = { x: 6, y: 12, width: 84, height: 72 };
  return paint(96, 96, [inked(96, 96, box, eyes(57, 35, 47, 7, 12)), "#ffffff"]);
}

/** Every icon by its address: its kind, and what draws it. */
const ICONS = new Map<string, readonly [type: string, draw: () => Buffer | string]>([
  // A tab. Browsers that take a vector draw this one at the size they need.
  ["/favicon.svg", ["image/svg+xml", () => vector(16)]],
  ["/favicon.png", ["image/png", () => png(icon(32))]],
  ["/favicon-48.png", ["image/png", () => png(icon(48))]],
  // The site installed as an app, in the app's own icon.
  ["/icon-192.png", ["image/png", () => png(icon(192))]],
  ["/icon-512.png", ["image/png", () => png(icon(512))]],
  // Home screens cut their own corners, so these are whole squares. Android may cut to a circle of
  // four fifths of the width: the whole ghost stands inside it.
  ["/icon-maskable-512.png", ["image/png", () => png(plate(512, 0.58), true)]],
  ["/apple-touch-icon.png", ["image/png", () => png(plate(180), true)]],
  ["/remote-badge.png", ["image/png", () => png(badge())]],
]);

/** Emits the icons into the build and serves them from the dev server. */
export function siteImagesPlugin(): Plugin {
  return {
    name: "ghost-site-images",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const found = ICONS.get(request.url ?? "");
        if (!found) return next();
        const [type, draw] = found;
        response.setHeader("Content-Type", type);
        response.end(draw());
      });
    },
    generateBundle() {
      for (const [path, [, draw]] of ICONS)
        this.emitFile({ type: "asset", fileName: path.slice(1), source: draw() });
    },
  };
}
