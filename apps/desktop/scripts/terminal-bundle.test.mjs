import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { commandPlan } from "./terminal-bundle.mjs";

test("each Windows package has a console command below bin and a separate main app", () => {
  for (const triple of ["x86_64-pc-windows-msvc", "aarch64-pc-windows-msvc"]) {
    const root = resolve("Ghost test");
    const plan = commandPlan(["--target", triple], {}, root);
    assert.deepEqual(plan.build.slice(-3), ["--target", triple, "--release"]);
    assert.equal(plan.built, join(root, "target", triple, "release", "ghost-command.exe"));
    assert.equal(plan.file, join(root, "target", triple, "release", "terminal", "ghost.exe"));
    assert.deepEqual(plan.config.bundle.resources, { [plan.file]: "bin/ghost.exe" });
    assert.ok(plan.build.includes("--locked"));
  }
  assert.throws(() => commandPlan(["--target", "../../other"], {}, resolve(".")));
  const debug = commandPlan(["--debug"], { CARGO_TARGET_DIR: resolve("separate") }, "");
  assert.equal(debug.built, join(resolve("separate"), "debug", "ghost-command.exe"));
  assert.ok(!debug.build.includes("--release"));
});
test("only an uninstall outside the install folder removes the terminal shortcut", () => {
  const hooks = readFileSync(
    new URL("../src-tauri/windows/hooks.nsh", import.meta.url),
    "utf8",
  ).replaceAll("\r", "");
  assert.match(
    hooks,
    /\$\{If\} \$UpdateMode <> 1\n\s+\$\{AndIf\} \$EXEDIR != \$INSTDIR\n\s+ExecWait .* --forget-terminal-path/u,
  );
});
