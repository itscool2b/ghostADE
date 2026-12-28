// Runs the Tauri CLI, and on a Mac sees to it that the disk image opens as a window made for it: the
// app, an arrow and Applications, over the ghost (bundle.macOS.dmg in tauri.conf.json, drawn by
// app-icons.mjs). bundle.mjs builds with it. Publish packages the app it has compiled with it:
//
//   node scripts/disk-image.mjs bundle --target universal-apple-darwin --bundles app,dmg
//
// The Finder lays that window out for Tauri, from an AppleScript. Where CI is set Tauri leaves the
// layout away, and the script waits for the Finder without an end. So here it is asked for on CI too,
// a Finder that has not answered in two minutes is given up, and an app whose image could not be made
// is packaged once more without the layout: an image that opens as a plain window is still a release.
//
// It also asks for an Xcode that can compile the app's icon in layers (icons/Ghost.icon). With an
// older one Tauri leaves the layers out and only says so in its log, and macOS 26 then shades the
// ghost and sets every small icon in a grey frame. No release may leave without them.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageDir } from "./appimage-media.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const tauriCli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");

/** Tauri's own switch for its layout under CI, in its source: only this word turns it on. */
export const LAYOUT = { TAURI_BUNDLER_DMG_IGNORE_CI: "true" };
/** Without the layout: what Tauri does by itself on CI, asked for on a person's Mac as well. */
export const PLAIN = { TAURI_BUNDLER_DMG_IGNORE_CI: "false", CI: "true" };

/** The Finder's script while it runs: its file is the one Tauri's shell script made for it. */
function layouts() {
  const { stdout } = spawnSync("pgrep", ["-f", "osascript.*createdmg\\.tmp"], { encoding: "utf8" });
  return (stdout ?? "").split(/\s+/u).filter(Boolean).map(Number);
}

/** The Xcode that compiles the icon's layers, by its first number, or 0 without one. */
function xcodeVersion() {
  const asked = ["--version", "--output-format", "human-readable-text"];
  const { stdout } = spawnSync("actool", asked, { encoding: "utf8" });
  return Number(/short-bundle-version: (\d+)/u.exec(stdout ?? "")?.[1] ?? 0);
}

/** What lies in one of Tauri's bundle folders with this ending, made since `since`. */
const made = (folder, ending, since) =>
  existsSync(folder) &&
  readdirSync(folder).some(
    (name) => name.endsWith(ending) && statSync(join(folder, name)).mtimeMs >= since,
  );

/**
 * Runs `tauri ...args` in `env` and answers its exit code. The rest is for the tests: the machine,
 * the CLI, its Xcode, how long the Finder has, how often it is looked at, and how its script is found
 * and ended.
 */
export async function tauri(
  args,
  env,
  {
    platform = process.platform,
    cli = tauriCli,
    xcode = xcodeVersion,
    patience = 120_000,
    every = 5_000,
    running = layouts,
    end = (pid) => process.kill(pid),
  } = {},
) {
  const run = (extra) =>
    new Promise((done, failed) => {
      const child = spawn(process.execPath, [cli, ...args], {
        stdio: "inherit",
        env: { ...env, ...extra },
      });
      child.on("error", failed);
      child.on("close", (code) => done(code ?? 1));
    });
  if (platform !== "darwin") return run({});
  if (xcode() < 26) {
    const without = "Ghost: only Xcode 26 or newer compiles the app's icon in layers.";
    if (env.CI) {
      console.error(`${without} Choose one with xcode-select.`);
      return 1;
    }
    console.warn(`${without} This app gets the plain one, which macOS 26 shades and frames.`);
  }

  // A little earlier than now: a file's time can be coarser than the clock.
  const since = Date.now() - 2_000;
  const seen = new Map();
  const watch = setInterval(() => {
    for (const pid of running()) {
      if (!seen.has(pid)) seen.set(pid, Date.now());
      if (Date.now() - seen.get(pid) < patience) continue;
      console.warn("Ghost: the Finder does not lay the disk image out. Its script is ended.");
      try {
        end(pid);
      } catch {
        // It went by itself.
      }
    }
  }, every);
  const code = await run(LAYOUT).finally(() => clearInterval(watch));
  const bundles = dirname(imageDir(args, env, repoRoot));
  const unpacked =
    made(join(bundles, "macos"), ".app", since) && !made(join(bundles, "dmg"), ".dmg", since);
  if (code === 0 || !unpacked) return code;
  console.warn("Ghost: the app is made and its disk image is not. Once more, as a plain window.");
  return run(PLAIN);
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exit(await tauri(process.argv.slice(2), process.env));
