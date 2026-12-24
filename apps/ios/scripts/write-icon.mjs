// Writes the iPhone app icon, apps/ios/Ghost/Resources/Assets.xcassets/AppIcon.appiconset, drawn by
// packages/ui/scripts/icon.mts as every other icon of Ghost's is: the ghost as large and as high on
// its tile as on the owner's sheet. Each is 1024 square and full bleed, for iOS cuts the corners:
//   AppIcon.png         the ghost in its own light blue on white, with no alpha channel, as the App
//                       Store requires.
//   AppIcon-Dark.png    the same ghost on the sheet's near black, which iOS shows in dark.
//   AppIcon-Tinted.png  the ghost in white on nothing: iOS tints it and draws the background.
//
//   node apps/ios/scripts/write-icon.mjs          write the catalog
//   node apps/ios/scripts/write-icon.mjs --check  fail when it is out of date (CI)
//
// The check compares the pixels, for another zlib may pack the same ones into other bytes.
import { join } from "node:path";
import { ghost, paint, pixels, png } from "../../../packages/ui/scripts/icon.mts";
import {
  APP_ICON,
  LOGO_COLOR,
  LOGO_TILE,
  LOGO_VIEWBOX,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { emit, finish, repo, xcodeJson } from "./lib.mjs";

const SCRIPT = "node apps/ios/scripts/write-icon.mjs";
const CATALOG = repo("apps/ios/Ghost/Resources/Assets.xcassets");
const ICONSET = join(CATALOG, "AppIcon.appiconset");
const SIZE = 1024;

/** The ghost where the sheet has it, its edges on whole pixels. */
const x = Math.round((SIZE * (1 - APP_ICON.ghost)) / 2);
const width = SIZE - 2 * x;
const height = Math.round((width * LOGO_VIEWBOX[1]) / LOGO_VIEWBOX[0]);
const y = Math.round((SIZE - height) / 2 + SIZE * APP_ICON.low);
const mark = ghost(SIZE, SIZE, { x, y, width, height });
const whole = new Float64Array(SIZE * SIZE).fill(1);

/** Whether two PNGs hold the same picture. */
function samePicture(a, b) {
  try {
    const [one, other] = [pixels(a), pixels(b)];
    return one.width === other.width && Buffer.from(one.rgba).equals(Buffer.from(other.rgba));
  } catch {
    return false;
  }
}

const INFO = { author: "xcode", version: 1 };
const image = (filename, appearance) => ({
  ...(appearance ? { appearances: [{ appearance: "luminosity", value: appearance }] } : {}),
  filename,
  idiom: "universal",
  platform: "ios",
  size: `${SIZE}x${SIZE}`,
});

for (const [file, tile] of [
  ["AppIcon.png", "#ffffff"],
  ["AppIcon-Dark.png", LOGO_TILE],
]) {
  const picture = paint(SIZE, SIZE, [whole, tile], [mark, LOGO_COLOR]);
  emit(join(ICONSET, file), png(picture, true), samePicture);
}
emit(join(ICONSET, "AppIcon-Tinted.png"), png(paint(SIZE, SIZE, [mark, "#ffffff"])), samePicture);
emit(
  join(ICONSET, "Contents.json"),
  `${xcodeJson({
    images: [
      image("AppIcon.png"),
      image("AppIcon-Dark.png", "dark"),
      image("AppIcon-Tinted.png", "tinted"),
    ],
    info: INFO,
  })}\n`,
);
emit(join(CATALOG, "Contents.json"), `${xcodeJson({ info: INFO })}\n`);
finish(SCRIPT);
