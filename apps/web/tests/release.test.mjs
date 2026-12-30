// Offline synthetic release qualification. No network, release keys, installers or publication.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkEngines, firefox } from "../../desktop/scripts/engines.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const repo = resolve(app, "../..");
const require = createRequire(import.meta.url);
const router = join(dirname(require.resolve("@react-router/dev/package.json")), "bin.js");
const env = { ...process.env };
delete env.GHOST_RELEASE_STAGE;
const cargo = env.CARGO ?? "cargo";
function run(command, args, variables = env, cwd = repo) {
  const result = spawnSync(command, args, {
    cwd,
    env: variables,
    encoding: "utf8",
    windowsHide: true,
    // The first locked build on a cold Intel Mac also fetches and compiles the release tool.
    timeout: command === cargo ? 360000 : 180000,
    maxBuffer: 2 * 1024 * 1024,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return result;
}
await mkdir(join(repo, "target"), { recursive: true });
const scratch = await mkdtemp(join(repo, "target/release-preview-"));
const artifacts = join(scratch, "artifacts");
const stage = join(scratch, "stage");
await mkdir(artifacts);
const fixture = JSON.parse(
  await readFile(join(repo, "crates/ghost-release/tests/fixtures/signatures.json"), "utf8"),
);
env.GHOST_UPDATER_PUBLIC_KEY = fixture.public_key;
const entries = [
  ["macos_universal_dmg", "ghost-universal.dmg"],
  ["macos_universal_updater", "Ghost.app.tar.gz"],
  ["windows_x64_nsis", "ghost-x64.exe"],
  ["windows_arm64_nsis", "ghost-arm64.exe"],
  ["linux_x64_appimage", "auracode-x86_64.AppImage"],
  ["linux_x64_deb", "auracode-amd64.deb"],
  ["linux_x64_rpm", "auracode-x86_64.rpm"],
  ["linux_x64_server", "ghost-serve_0.1.0_linux_x64.tar.gz"],
  ["linux_arm64_server", "ghost-serve_0.1.0_linux_arm64.tar.gz"],
];
const plan = {
  channel: "staging",
  version: "0.1.0",
  pub_date: "2026-10-26T12:00:00Z",
  notes: "Synthetic browser fixture. Not an installer.\n<script>not executable</script>",
  public_key: fixture.public_key,
  windows_signed: true,
  macos_notarized: true,
  artifacts: [],
};
for (const [kind, file] of entries) {
  await writeFile(join(artifacts, file), fixture.artifact);
  const signature = kind === "macos_universal_dmg" ? null : `${file}.sig`;
  if (signature) await writeFile(join(artifacts, signature), fixture.signature);
  plan.artifacts.push({ kind, file, signature });
}
await writeFile(join(scratch, "plan.json"), JSON.stringify(plan));
run(cargo, [
  "run",
  "--locked",
  "-p",
  "ghost-release",
  "--",
  "prepare",
  join(scratch, "plan.json"),
  artifacts,
  stage,
]);
try {
  run(process.execPath, [router, "build"], { ...env, GHOST_RELEASE_STAGE: stage }, app);
  const html = await readFile(join(app, "build/client/download/index.html"), "utf8");
  const home = await readFile(join(app, "build/client/index.html"), "utf8");
  const catalog = JSON.parse(await readFile(join(stage, "downloads.json"), "utf8"));
  // The home page is whole, and every installer of this release is on it as well.
  for (const part of ["agents", "handoff", "remote", "features", "trust", "faq", "download"])
    assert.ok(home.includes(`id="${part}"`), part);
  assert.match(html, /Staging preview/);
  assert.doesNotMatch(html, /Installer coming soon|Not published/);
  // Both platform checks can pass while Linux still has only updater signatures.
  assert.equal(catalog.release.signed, true);
  assert.equal(catalog.release.publisher_signed, false);
  assert.equal(catalog.release.windows_signed, true);
  assert.equal(catalog.release.macos_notarized, true);
  assert.doesNotMatch(html, /These installers are unsigned/);
  assert.match(html, /Once installed, Ghost updates itself/);
  assert.doesNotMatch(html, /Run anyway|no publisher signature/);
  assert.match(html, /Digital Signatures/);
  assert.match(html, /Apple has notarized the Mac app/);
  assert.match(html, /drag Ghost into Applications/);
  assert.doesNotMatch(html, /Apple has not notarized|Open Anyway/);
  for (const download of catalog.release.downloads)
    assert.match(
      download.url,
      /^https:\/\/github\.com\/itscool2b\/ghostADE\/releases\/download\/staging-v/,
    );
  assert.match(html, /&lt;script&gt;not executable&lt;\/script&gt;/);
  for (const download of catalog.release.downloads) {
    const link = `href="/get/staging-v${catalog.release.version}/${download.file}"`;
    assert.ok(html.includes(link) && home.includes(link), download.label);
    assert.ok(html.includes(download.sha256));
  }
  const build = join(app, "build/client");
  const server = createServer(async (request, response) => {
    try {
      let path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      if (!extname(path)) path += "/index.html";
      const file = resolve(build, `.${path}`);
      if (!file.startsWith(build + sep)) throw new Error("Outside static build");
      const types = {
        ".html": "text/html",
        ".css": "text/css",
        ".woff2": "font/woff2",
        ".woff": "font/woff",
        ".png": "image/png",
      };
      const body = await readFile(file);
      response.writeHead(200, {
        "Content-Type": types[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("Not found");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  // Inspect the already rendered document with scripting disabled. No request leaves this test.
  try {
    const engines = checkEngines();
    if (process.env.GHOST_RELEASE_FIREFOX === "1") engines.push(["firefox", firefox]);
    for (const [engine, launcher] of engines) {
      const browser = await launcher.launch();
      try {
        const context = await browser.newContext({
          javaScriptEnabled: false,
          reducedMotion: "reduce",
          viewport: { width: 1440, height: 1100 },
        });
        await context.route("**/*", (route) =>
          route.request().url().startsWith(base) ? route.continue() : route.abort(),
        );
        const page = await context.newPage();
        await page.goto(`${base}/download`, { waitUntil: "networkidle" });
        for (const download of catalog.release.downloads) {
          assert.equal(
            await page
              .getByRole("link", { name: `Download ${download.label}`, exact: true })
              .getAttribute("href"),
            `/get/staging-v${catalog.release.version}/${download.file}`,
          );
        }
        assert.equal(
          await page.getByRole("link", { name: "All SHA-256 checksums" }).getAttribute("href"),
          catalog.release.checksums_url,
        );
        await page.screenshot({
          path: join(scratch, `${engine}-release-no-js.png`),
          fullPage: true,
        });
        const serverSection = page.locator('section[aria-labelledby="server"]');
        assert.equal(
          await serverSection.getByRole("link", { name: "install script" }).getAttribute("href"),
          "/install.sh",
        );
        for (const colorScheme of ["light", "dark"]) {
          await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
          for (const [width, height] of [
            [320, 640],
            [390, 844],
            [844, 390],
            [1366, 640],
            [3840, 2160],
          ]) {
            await page.setViewportSize({ width, height });
            assert.ok(
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              engine + " overflows at " + width,
            );
            if (width === 320 || width === 1366) {
              await serverSection.screenshot({
                path: join(scratch, engine + "-server-" + colorScheme + "-" + width + ".png"),
              });
            }
          }
        }
        console.log(
          `${engine}: all ${catalog.release.downloads.length} download links, checksums and release notes work without JavaScript`,
        );
      } finally {
        await browser.close();
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  // A modified artifact prevents any site build from activating its catalog.
  await writeFile(join(stage, "releases/0.1.0/ghost-x64.exe"), "tampered");
  const rejected = spawnSync(process.execPath, [router, "build"], {
    cwd: app,
    env: { ...env, GHOST_RELEASE_STAGE: stage },
    encoding: "utf8",
    timeout: 180000,
    windowsHide: true,
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /release stage failed offline verification/);
} finally {
  // Leave the normal unpublished site in build/client after the synthetic check.
  run(process.execPath, [router, "build"], env, app);
  run(process.execPath, ["scripts/headers.mjs"], env, app);
}
