// The icon files are what app-icons.mjs draws today, nothing else lies beside them, and the ghost
// keeps two eyes at every size. After a change to the mark: pnpm --filter @ghost/desktop icons
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { icon, pixels } from "../../../packages/ui/scripts/icon.mts";
import { LOGO_CAP, LOGO_COLOR } from "../../../packages/ui/src/graphite/logoPaths.ts";
import { appIcons } from "./app-icons.mjs";

const tauri = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri");
const drawn = appIcons();
const config = (name) => JSON.parse(readFileSync(resolve(tauri, name), "utf8"));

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
  const { bundle } = config("tauri.conf.json");
  const { installerIcon, uninstallerIcon, sidebarImage } = bundle.windows.nsis;
  const { background } = bundle.macOS.dmg;
  for (const path of [...bundle.icon, installerIcon, uninstallerIcon, sidebarImage, background]) {
    assert.ok(known.has(resolve(tauri, path)), path);
    assert.ok(existsSync(resolve(tauri, path)), path);
  }
});

test("a Mac gets the icon in layers beside the picture that the systems before 26 take", () => {
  // Tauri replaces a list whole, and takes the first .icns it comes to before it compiles a folder.
  const icons = config("tauri.macos.conf.json").bundle.icon;
  assert.deepEqual(icons, [...config("tauri.conf.json").bundle.icon, "icons/Ghost.icon"]);
  const layers = JSON.parse(drawn.get("icons/Ghost.icon/icon.json"));
  const white = { solid: "srgb:1.00000,1.00000,1.00000,1.00000" };
  assert.deepEqual(
    layers["fill-specializations"],
    [{ value: white }, { appearance: "dark", value: white }],
    "a tile that does not say it is white in dark is darkened by the system",
  );
  for (const group of layers.groups) {
    assert.deepEqual(
      [group.shadow.kind, group.specular, group.translucency.enabled],
      ["none", false, false],
      "the ghost is flat: no shadow, no light, nothing shows through",
    );
    for (const layer of group.layers) {
      assert.equal(layer.glass, false);
      assert.ok(drawn.has(`icons/Ghost.icon/Assets/${layer["image-name"]}`), layer.name);
    }
  }
});

test("one ghost shows in each look a Mac has: in its colours, or drawn for one", () => {
  const { groups } = JSON.parse(drawn.get("icons/Ghost.icon/icon.json"));
  /** The drawings that show in an appearance. One it does not name is as in every other. */
  const shown = (appearance) =>
    groups.flatMap(({ layers }) =>
      layers
        .filter((layer) => {
          const said = layer["hidden-specializations"];
          const own = said.find((one) => one.appearance === appearance);
          return !(own ?? said.find((one) => !one.appearance)).value;
        })
        .map((layer) => layer["image-name"]),
    );
  assert.deepEqual([shown("light"), shown("dark")], [["ghost.svg"], ["ghost.svg"]]);
  // Clear and tinted icons have one colour, and three laid on each other would be one blot.
  assert.deepEqual(shown("tinted"), ["ghost-ink.svg"]);
  const asset = (name) => String(drawn.get(`icons/Ghost.icon/Assets/${name}`));
  const fills = (name) => new Set(asset(name).match(/fill="[^"]+"/g));
  assert.equal(fills("ghost.svg").size, 4, "under the cap, the ghost, its eyes and the cap");
  assert.equal(fills("ghost-ink.svg").size, 1);
});

test("the ghost has two eyes and its cap at every size Windows draws, and stands clear of its tile", () => {
  const frames = pictures("icon.ico", drawn.get("icons/icon.ico"));
  const red = (hex) => Number.parseInt(hex.slice(1, 3), 16);
  for (const { width, height, rgba } of frames) {
    assert.equal(width, height);
    // How much of the ghost a pixel has. Its blue has less red than the white tile and its eyes.
    const blue = (x, y) => {
      const at = (y * width + x) * 4;
      return ((255 - rgba[at]) / (255 - red(LOGO_COLOR))) * (rgba[at + 3] / 255);
    };
    // Through the middle of the eyes: ghost, eye, ghost, eye, ghost.
    const y = Math.round(height * 0.375);
    const row = Array.from({ length: width }, (_, x) => blue(x, y));
    const clear = row.map((value) => value < 0.5);
    const from = row.findIndex((value) => value > 0.9);
    const to = width - 1 - [...row].reverse().findIndex((value) => value > 0.6);
    let eyes = 0;
    for (let x = from; x <= to; x++) if (clear[x] && !clear[x - 1]) eyes++;
    assert.equal(eyes, 2, `${width}px: ${row.map((value) => value.toFixed(1)).join(" ")}`);
    // Over them the cap, in its whole navy somewhere.
    const above = Array.from({ length: y * width }, (_, i) => rgba[i * 4]);
    assert.ok(above.includes(red(LOGO_CAP.light)), `${width}px: the ghost has no cap`);
    for (let i = 0; i < width; i++)
      // The hairline of a large tile counts for a quarter.
      for (const [x, edge] of [
        [i, 0],
        [i, height - 1],
        [0, i],
        [width - 1, i],
      ])
        assert.ok(blue(x, edge) < 0.3, `${width}px: the ghost touches the edge at ${x}, ${edge}`);
  }
});

test("a program built again takes the icons as they are now", () => {
  // tauri-build puts Windows' into the program and says nothing of it to Cargo.
  assert.match(readFileSync(resolve(tauri, "build.rs"), "utf8"), /"cargo:rerun-if-changed=icons"/);
});

test("a small tile without a drawing of its own is refused, never shrunk", () => {
  assert.throws(() => icon(17), /no ghost is drawn for a tile of 17px/);
});
