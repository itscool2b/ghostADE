// Draws every icon of the desktop app from the one mark (packages/ui/scripts/icon.mts) and writes the
// files the builds take. Run with: pnpm --filter @ghost/desktop icons
//
//   icons/icon.ico                Windows: the app, its shortcuts, the taskbar and the installer
//   icons/icon.icns               macOS up to 15, and the disk image
//   icons/Ghost.icon              macOS from 26 on: the icon in layers, which Tauri compiles
//   icons/32x32.png, 128x128.png  Linux, and @2x
//   icons/tray/16.png to 48.png   the notification area on Windows, one for each screen scale, and Linux
//   icons/tray/menu-bar.png       the menu bar on macOS, which draws it in its own colour
//   windows/installer.bmp         beside the installer's first and last page
//   macos/disk-image.png          behind the app and Applications as the disk image opens
//
// app-icons.test.mjs fails when a file is no longer what this draws.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  bmp,
  cover,
  eyes,
  ghost,
  icns,
  ico,
  icon,
  inked,
  layered,
  outline,
  paint,
  place,
  png,
} from "../../../packages/ui/scripts/icon.mts";
import {
  LOGO_VIEWBOX,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "../../../packages/ui/src/graphite/logoPaths.ts";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri");

/**
 * Every size Windows asks for at the screen scales it offers, so it never shrinks one itself. The
 * first is what `tauri dev` takes.
 */
const WINDOWS = [32, 16, 20, 24, 28, 30, 36, 40, 42, 48, 54, 56, 60, 64, 72, 80, 84, 96, 128, 256];

/** macOS keeps room round an icon's tile for its shadow: 824 of 1024 are tile. Linux docks do too. */
const inset = (size) => icon(size, 2 * Math.ceil((size * 824) / 1024 / 2));

/** The notification area's icon at each screen scale, from 100% to 300%. */
const TRAY = [16, 20, 24, 28, 32, 36, 40, 48];

/**
 * 22 points at twice their density, the menu bar's whole height, with a ghost of 18. The gap under its
 * cap falls on one row of pixels there.
 */
function menuBar() {
  const box = { x: 4, y: 6, width: 36, height: 31 };
  return paint(44, 44, [inked(44, 44, box, eyes(26, 16, 21, 3, 5)), "#000000"]);
}

/**
 * The installer's side: a ghost that comes up from the foot of its panel, with its whole cap in it,
 * under the name. The installer scales a bitmap by leaving out rows and columns, so this one is three
 * times the size it is shown at on a plain screen, and each of its pixels is the mean of the nine
 * around it: whichever are left, its edges stay smooth.
 */
function installer() {
  const scale = 3;
  const [width, height] = [164 * scale, 314 * scale];
  const [across, down] = LOGO_VIEWBOX;
  const wide = 212 * scale;
  const rising = { x: -46 * scale, y: 176 * scale, width: wide, height: (wide * down) / across };
  const em = 22 * scale;
  const line = { x: 18 * scale, y: 42 * scale, width: (WORDMARK_WIDTH * em) / 1000, height: em };
  const name = place(outline(WORDMARK_PATH), [WORDMARK_WIDTH, 1000], line);
  return paint(
    width,
    height,
    [new Float64Array(width * height).fill(1), "#eef1f6"],
    ...ghost(width, height, rising).map(([part, color]) => [soft(part, width, height), color]),
    [soft(cover(name, width, height), width, height), "#0b0d12"],
  );
}

/** A straight line with round ends. */
function line([x0, y0], [x1, y1], thick) {
  const steps = 16;
  const along = Math.atan2(y1 - y0, x1 - x0);
  const end = (x, y, turn) =>
    Array.from({ length: steps + 1 }, (_, i) => {
      const at = along + (turn + i / steps) * Math.PI;
      return [x + (Math.cos(at) * thick) / 2, y + (Math.sin(at) * thick) / 2];
    });
  return [[...end(x1, y1, -0.5), ...end(x0, y0, 0.5)]];
}

/**
 * The window of the Mac's disk image, 660 by 400 points at twice their density. The app stands left
 * and Applications right (`dmg` in tauri.conf.json), an arrow says what goes where, and the ghost
 * looks up at them over the window's edge. The title bar takes 28 points of it, 32 since macOS 26:
 * the foot of the picture is not seen.
 */
function diskImage() {
  const scale = 2;
  const [width, height] = [660 * scale, 400 * scale];
  const [across, down] = LOGO_VIEWBOX;
  const wide = 204 * scale;
  const peeking = {
    x: (width - wide) / 2,
    y: 264 * scale,
    width: wide,
    height: (wide * down) / across,
  };
  const [from, tip, middle, wing] = [294, 366, 170, 15].map((points) => points * scale);
  const arrow = [
    line([from, middle], [tip, middle], 4 * scale),
    line([tip - wing, middle - wing], [tip, middle], 4 * scale),
    line([tip - wing, middle + wing], [tip, middle], 4 * scale),
  ];
  return paint(
    width,
    height,
    [new Float64Array(width * height).fill(1), "#ffffff"],
    ...ghost(width, height, peeking),
    ...arrow.map((part) => [cover(part, width, height), "#0b0d12"]),
  );
}

/** Each pixel as the mean of the three by three around it. */
function soft(part, width, height) {
  const at = (x, y) =>
    part[Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))];
  const near = [-1, 0, 1];
  return part.map((_, i) => {
    const [x, y] = [i % width, Math.floor(i / width)];
    let sum = 0;
    for (const dy of near) for (const dx of near) sum += at(x + dx, y + dy);
    return sum / 9;
  });
}

/** Every file, by its path in src-tauri. */
export const appIcons = () =>
  new Map([
    ["icons/icon.ico", ico(WINDOWS.map((size) => icon(size)))],
    ["icons/icon.icns", icns(inset)],
    ...[...layered(["macOS"])].map(([path, text]) => [
      `icons/Ghost.icon/${path}`,
      Buffer.from(text),
    ]),
    ["icons/32x32.png", png(inset(32))],
    ["icons/128x128.png", png(inset(128))],
    ["icons/128x128@2x.png", png(inset(256))],
    ...TRAY.map((size) => [`icons/tray/${size}.png`, png(icon(size))]),
    ["icons/tray/menu-bar.png", png(menuBar())],
    ["windows/installer.bmp", bmp(installer())],
    ["macos/disk-image.png", png(diskImage(), true, 2)],
  ]);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [path, bytes] of appIcons()) {
    const target = resolve(app, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    console.log(`Wrote ${path} (${bytes.length} bytes)`);
  }
}
