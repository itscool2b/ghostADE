// A disposable home, a loopback origin and the actual installer. On Publish the bytes
// are the very archive about to be signed. CI uses a small synthetic archive.
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const source = await readFile(new URL("../../apps/web/public/install.sh", import.meta.url), "utf8");

test("the standalone installer requires HTTPS on every hop and no elevated privileges", () => {
  assert.match(source, /--proto '=https' --proto-redir '=https'/u);
  assert.match(source, /id -u/u);
  assert.doesNotMatch(source, /sudo|curl.*\|\s*(?:ba)?sh/u);
  assert.match(source, /server-release\.txt/u);
  assert.match(source, /SHA256SUMS/u);
});

test("a verified native archive installs once, updates, and survives rejected replacements", {
  skip: process.platform !== "linux" || process.getuid() === 0,
  timeout: 120000,
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ghost-install-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, "empty home");
  await mkdir(home);
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const supplied = process.env.GHOST_TEST_ARCHIVE;
  const file = supplied ? basename(supplied) : `ghost-serve_0.1.0_linux_${arch}.tar.gz`;
  const version = /^ghost-serve_(\d+\.\d+\.\d+)_linux_/u.exec(file)[1];
  assert.equal(file, `ghost-serve_${version}_linux_${arch}.tar.gz`);
  if (!supplied) {
    await writeFile(join(root, "ghost"), `#!/bin/sh\necho "Ghost ${version}"\n`, { mode: 0o755 });
    await run("tar", ["-C", root, "-czf", join(root, file), "ghost"]);
  }
  const archive = await readFile(supplied ?? join(root, file));
  const digest = createHash("sha256").update(archive).digest("hex");
  const line = `${digest}  ${file}\n`;
  const sumPath = `/releases/download/v${version}/SHA256SUMS`;
  const archivePath = `/releases/download/v${version}/${file}`;
  const resources = new Map([
    ["/server-release.txt", line],
    [sumPath, line],
    [archivePath, archive],
  ]);
  const server = createServer((req, res) => {
    if (!resources.has(req.url)) res.writeHead(404);
    res.end(resources.get(req.url));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const script = join(root, "install.sh");
  await writeFile(
    script,
    source
      .replaceAll("https://onghost.dev", origin)
      .replaceAll("https://github.com/itscool2b/ghostADE", origin)
      .replaceAll("'=https'", "'=http'"),
  );
  const install = () => run("sh", [script], { env: { HOME: home, PATH: "/usr/bin:/bin" } });
  const executable = join(home, ".local/bin/ghost");
  const installed = async () =>
    assert.equal((await run(executable, ["serve", "--version"])).stdout.trim(), `Ghost ${version}`);
  await install();
  await installed();
  const profile = join(home, ".local/share/ghost-serve");
  await mkdir(profile, { recursive: true, mode: 0o700 });
  const saved = join(profile, "preserved");
  await writeFile(saved, "keep");
  await install();
  await installed();
  assert.equal(await readFile(saved, "utf8"), "keep");
  resources.set(archivePath, Buffer.from("corrupt"));
  await assert.rejects(install(), /integrity check/u);
  await installed();
  resources.set(sumPath, "wrong release");
  await assert.rejects(install(), /published checksums disagree/u);
  resources.set("/server-release.txt", line + line);
  await assert.rejects(install(), /Ambiguous/u);
  await rm(executable);
  await writeFile(executable, "my program");
  await assert.rejects(install(), /Another program/u);
  assert.equal(await readFile(executable, "utf8"), "my program");
});
