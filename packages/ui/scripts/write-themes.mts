/**
 * Writes what is generated from themes.ts: `node packages/ui/scripts/write-themes.mts`.
 * src/graphite/themes.css holds every theme's palette, the desktop's theme_colors.rs the colours its
 * native window takes from each, and the website's theme-colors.css the app it draws in each.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { nativeColorsRust, themesCss } from "../src/graphite/themes.ts";
import { GRAPHITE_THEMES } from "../src/graphite/tokens.ts";
import { drawnAppCss } from "./drawn-app.mts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const tokensCss = readFileSync(at("../src/graphite/tokens.css"), "utf8").replace(/\r\n/g, "\n");

for (const [path, text] of [
  ["../src/graphite/themes.css", themesCss()],
  ["../../../apps/desktop/src-tauri/src/theme_colors.rs", nativeColorsRust(GRAPHITE_THEMES)],
  ["../../../apps/web/app/styles/theme-colors.css", drawnAppCss(tokensCss)],
] as const) {
  const target = at(path);
  writeFileSync(target, text);
  console.log(`Wrote ${target}`);
}
