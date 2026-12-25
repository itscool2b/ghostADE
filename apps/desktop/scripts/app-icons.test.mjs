// The icon files are what app-icons.mjs draws today, nothing else lies beside them, and the ghost
// keeps two eyes at every size. After a change to the mark: pnpm --filter @ghost/desktop icons
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { icon, pixels } from "../../../packages/ui/scripts/icon.mts";
import { appIcons } from "./app-icons.mjs";

const tauri = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri");
const drawn = appIcons();

/** The pictures inside a file, as pixels: how zlib packs them may differ from one Node to the next. */
function pictures(path, bytes) {
  if (path.endsWith(".png")) return [pixels(bytes)];
  if (path.endsWith(".ico"))
    return Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => {
      const [length, start] = [bytes.readUInt32LE(14 + 16 * i), bytes.readUInt32LE(18 + 16 * i)];
      return pixels(bytes.subarray(start, start + length));
    });
  if (path.endsWith(".icns")) {
    const parts = [];
    for (let at = 8; at < bytes.length; at += bytes.readUInt32BE(at + 4)) {
      const data = bytes.subarray(at + 8, at + bytes.readUInt32BE(at + 4));
      const type = bytes.toString("latin1", at, at + 4);
      parts.push([type, data.toString("latin1", 1, 4) === "PNG" ? pixels(data) : data]);
    }
    return parts;
  }
  return [bytes];
}

test("every icon is what the script draws", () => {
  for (const [path, bytes] of drawn)
    assert.deepEqual(
      pictures(path, readFileSync(resolve(tauri, path))),
      pictures(path, bytes),
      `${path} is out of date: run pnpm --filter @ghost/desktop icons`,
    );
});

test("no icon is left over, and the app and its installers take these", () => {
  const files = readdirSync(resolve(tauri, "icons"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => resolve(entry.parentPath, entry.name));
  const known = new Set([...drawn.keys()].map((path) => resolve(tauri, path)));
  assert.deepEqual(
    files.filter((file) => !known.has(file)),
    [],
  );
  const { bundle } = JSON.parse(readFileSync(resolve(tauri, "tauri.conf.json"), "utf8"));
  const { installerIcon, uninstallerIcon, sidebarImage } = bundle.windows.nsis;
  const { background } = bundle.macOS.dmg;
  for (const path of [...bundle.icon, installerIcon, uninstallerIcon, sidebarImage, background]) {
    assert.ok(known.has(resolve(tauri, path)), path);
    assert.ok(existsSync(resolve(tauri, path)), path);
  }
});

test("the ghost has two eyes at every size Windows draws, and stands clear of its tile", () => {
  const frames = pictures("icon.ico", drawn.get("icons/icon.ico"));
  for (const { width, height, rgba } of frames) {
    assert.equal(width, height);
    const blue = (x, y) => rgba[(y * width + x) * 4 + 2] / 255;
    // Through the middle of the eyes: ghost, eye, ghost, eye, ghost.
    const y = Math.round(height * 0.375);
    const row = Array.from({ length: width }, (_, x) => blue(x, y));
    const dark = row.map((value) => value < 0.5);
    const from = row.findIndex((value) => value > 0.9);
    const to = width - 1 - [...row].reverse().findIndex((value) => value > 0.6);
    let eyes = 0;
    for (let x = from; x <= to; x++) if (dark[x] && !dark[x - 1]) eyes++;
    assert.equal(eyes, 2, `${width}px: ${row.map((value) => value.toFixed(1)).join(" ")}`);
    for (let i = 0; i < width; i++)
      for (const [x, edge] of [
        [i, 0],
        [i, height - 1],
        [0, i],
        [width - 1, i],
      ])
        assert.ok(blue(x, edge) < 0.2, `${width}px: the ghost touches the edge at ${x}, ${edge}`);
  }
});

test("a small tile without a drawing of its own is refused, never shrunk", () => {
  assert.throws(() => icon(17), /no ghost is drawn for a tile of 17px/);
});
