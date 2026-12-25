// The disk image is laid out on CI too, and no release fails over how its window looks. A stand-in for
// the Tauri CLI notes what it was asked and makes the files it is told to.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LAYOUT, PLAIN, tauri } from "./disk-image.mjs";

const TARGET = "universal-apple-darwin";
const args = ["bundle", "--target", TARGET, "--bundles", "app,dmg"];

/** Runs it with a CLI whose every turn makes these files, waits and ends as told. */
async function bundle(turns, { ci = "true", ...options } = {}) {
  const folder = mkdtempSync(join(tmpdir(), "ghost-disk-image-"));
  try {
    const cli = join(folder, "tauri.mjs");
    writeFileSync(
      cli,
      `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
      const notes = ${JSON.stringify(join(folder, "notes"))};
      const turn = existsSync(notes) ? readFileSync(notes, "utf8").trim().split("\\n").length : 0;
      const { TAURI_BUNDLER_DMG_IGNORE_CI: layout, CI: ci } = process.env;
      appendFileSync(notes, JSON.stringify({ args: process.argv.slice(2), layout, ci }) + "\\n");
      const { makes = [], waits = 0, ends = 0 } = ${JSON.stringify(turns)}[turn];
      for (const file of makes) {
        const at = ${JSON.stringify(join(folder, TARGET, "release/bundle"))} + "/" + file;
        mkdirSync(at.slice(0, at.lastIndexOf("/")), { recursive: true });
        writeFileSync(at, "");
      }
      setTimeout(() => process.exit(ends), waits);`,
    );
    const env = { ...process.env, CARGO_TARGET_DIR: folder, CI: ci };
    const mac = { platform: "darwin", cli, xcode: () => 26, running: () => [] };
    const code = await tauri(args, env, { ...mac, ...options });
    const notes = join(folder, "notes");
    const lines = existsSync(notes) ? readFileSync(notes, "utf8").trim().split("\n") : [];
    return { code, asked: lines.map((line) => JSON.parse(line)) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const APP = "macos/Ghost.app";
const IMAGE = "dmg/Ghost_1.2.3_universal.dmg";
const laidOut = { args, layout: LAYOUT.TAURI_BUNDLER_DMG_IGNORE_CI, ci: "true" };
const plain = { args, layout: PLAIN.TAURI_BUNDLER_DMG_IGNORE_CI, ci: "true" };

test("the image is laid out on CI too", async () => {
  const { code, asked } = await bundle([{ makes: [APP, IMAGE] }]);
  assert.equal(code, 0);
  assert.deepEqual(asked, [laidOut]);
});

test("an app without its image is packaged once more, as a plain window", async () => {
  const { code, asked } = await bundle([
    { makes: [APP], ends: 1 },
    { makes: [APP, IMAGE], ends: 0 },
  ]);
  assert.equal(code, 0);
  assert.deepEqual(asked, [laidOut, plain]);
});

test("a build that made no app is not tried again, nor one that failed after its image", async () => {
  assert.deepEqual(await bundle([{ ends: 7 }]), { code: 7, asked: [laidOut] });
  assert.deepEqual(await bundle([{ makes: [APP, IMAGE], ends: 3 }]), { code: 3, asked: [laidOut] });
});

test("a Finder that never answers is given up", async () => {
  const ended = [];
  const { code } = await bundle([{ makes: [APP, IMAGE], waits: 900 }], {
    patience: 100,
    every: 20,
    running: () => (ended.length ? [] : [4711]),
    end: (pid) => ended.push(pid),
  });
  assert.equal(code, 0);
  assert.deepEqual(ended, [4711]);
});

test("no release is made with an Xcode that cannot compile the icon in layers", async () => {
  const makes = [APP, IMAGE];
  for (const xcode of [() => 0, () => 16])
    assert.deepEqual(await bundle([{ makes }], { xcode }), { code: 1, asked: [] });
  // On a person's own Mac the app is made all the same.
  const own = await bundle([{ makes }], { xcode: () => 16, ci: "" });
  assert.deepEqual(own, { code: 0, asked: [{ ...laidOut, ci: "" }] });
});

test("elsewhere the CLI runs as it is", async () => {
  const { code, asked } = await bundle([{ makes: [APP], ends: 1 }], {
    platform: "linux",
    xcode: () => 0,
  });
  assert.equal(code, 1);
  assert.deepEqual(asked, [{ args, ci: "true" }]);
});
