// Writes the iPhone app's icon, apps/ios/Ghost/Resources/AppIcon.icon, in layers, as Apple's Icon
// Composer keeps it (`layered` in packages/ui/scripts/icon.mts). The ghost is as large and as high on
// its tile as on the owner's sheet: in its own light blue, on white in light and on the sheet's near
// black in dark, and white where somebody has their icons tinted or clear. Xcode draws its sizes.
//
// In layers, for iOS lights an icon that is one picture: the ghost had a bright edge, a shadow at its
// foot and another blue there than at its head.
//
//   node apps/ios/scripts/write-icon.mjs          write the icon
//   node apps/ios/scripts/write-icon.mjs --check  fail when it is out of date (CI)
import { join } from "node:path";
import { layered } from "../../../packages/ui/scripts/icon.mts";
import { LOGO_TILE } from "../../../packages/ui/src/graphite/logoPaths.ts";
import { emit, finish, repo, xcodeJson } from "./lib.mjs";

const SCRIPT = "node apps/ios/scripts/write-icon.mjs";
const RESOURCES = repo("apps/ios/Ghost/Resources");

for (const [file, contents] of layered({ tile: "#ffffff", dark: LOGO_TILE, squares: "shared" }))
  emit(join(RESOURCES, "AppIcon.icon", file), contents);
emit(
  join(RESOURCES, "Assets.xcassets/Contents.json"),
  `${xcodeJson({ info: { author: "xcode", version: 1 } })}\n`,
);
finish(SCRIPT);
