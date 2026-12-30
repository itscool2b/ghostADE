// Windows needs a separate console subsystem binary. Keep the main executable and the command
// at different paths. Unix bundles already include the command in the application itself.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function commandPlan(args, env, repoRoot) {
  const target = env.CARGO_TARGET_DIR ? resolve(env.CARGO_TARGET_DIR) : join(repoRoot, "target");
  const at = args.indexOf("--target");
  const triple = at >= 0 ? args[at + 1] : args.find((a) => a.startsWith("--target="))?.slice(9);
  if (triple && !/^(x86_64|aarch64|i686)-pc-windows-(msvc|gnu|gnullvm)$/u.test(triple))
    throw new Error("The command needs a Windows build target.");
  const debug = args.includes("--debug") || args.includes("-d");
  const output = join(target, ...(triple ? [triple] : []), debug ? "debug" : "release");
  const built = join(output, "ghost-command.exe");
  const stage = join(output, "terminal");
  const file = join(stage, "ghost.exe");
  const build = [
    "build",
    "--locked",
    "-p",
    "ghost-command",
    "--bin",
    "ghost-command",
    "--target-dir",
    target,
  ];
  if (triple) build.push("--target", triple);
  if (!debug) build.push("--release");
  return {
    build,
    built,
    stage,
    file,
    config: { bundle: { resources: { [file]: "bin/ghost.exe" } } },
  };
}

export function stageCommand(args, env, repoRoot, sign) {
  const plan = commandPlan(args, env, repoRoot);
  const buildEnv = { ...env };
  delete buildEnv.TAURI_SIGNING_PRIVATE_KEY;
  delete buildEnv.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  const run = (command, arguments_) => {
    const result = spawnSync(command, arguments_, {
      cwd: repoRoot,
      env: buildEnv,
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.status !== 0)
      throw new Error("Ghost could not prepare the Windows terminal command.");
  };
  run(env.CARGO ?? "cargo", plan.build);
  mkdirSync(plan.stage, { recursive: true });
  copyFileSync(plan.built, plan.file);
  // The command travels as a mapped resource. Sign it before Tauri reads it.
  if (sign)
    run("pwsh.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      fileURLToPath(new URL("../../../.github/scripts/sign-windows.ps1", import.meta.url)),
      "-FilePath",
      plan.file,
    ]);
  args.push("--config", JSON.stringify(plan.config));
}
