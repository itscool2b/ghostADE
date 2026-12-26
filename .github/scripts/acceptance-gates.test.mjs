/** Verify the real final gate configuration without running hosted CI, agents or sign-in. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(resolve(root, path), "utf8");
const ci = read(".github/workflows/ci.yml");
const build = read(".github/workflows/build.yml");
const desktop = JSON.parse(read("apps/desktop/package.json"));
const scripts = "apps/desktop/scripts";
// Native evidence probes drive real installed agents, which hosted runners do not have: documented
// manual checks (docs/plugin-library.md), not CI gates.
const manual = new Set(["check-native-mcp.mjs"]);

test("every desktop acceptance script runs directly or through a checked aggregator", () => {
  const expected = readdirSync(resolve(root, scripts)).filter((file) =>
    /^check-.*\.mjs$/u.test(file),
  );
  const covered = new Set();
  function include(file) {
    if (covered.has(file)) return;
    covered.add(file);
    const source = read(`${scripts}/${file}`);
    for (const match of source.matchAll(/from\s+["']\.\/(check-[^"']+\.mjs)["']/gu)) {
      include(match[1]);
    }
    for (const match of source.matchAll(
      /spawn\(\s*process\.execPath,\s*\[\s*resolve\(app,\s*["']scripts\/(check-[^"']+\.mjs)["']\)/gu,
    )) {
      include(match[1]);
    }
    // A suite that runs a list of checks on its own server (check-customization-suite.mjs).
    if (/resolve\(app,\s*["']scripts["'],\s*script\)/u.test(source)) {
      for (const match of source.matchAll(/["'](check-[\w-]+\.mjs)["']/gu)) include(match[1]);
    }
  }
  for (const match of ci.matchAll(/@ghost\/desktop\s+exec node scripts\/(check-[^\s]+\.mjs)/gu))
    include(match[1]);
  for (const match of ci.matchAll(/@ghost\/desktop\s+(check:[\w-]+)/gu)) {
    const command = desktop.scripts[match[1]];
    assert.ok(command, `Missing package command ${match[1]}`);
    const file = /^node scripts\/(check-[\w-]+\.mjs)$/u.exec(command);
    assert.ok(file, `Review acceptance command ${match[1]}: ${command}`);
    include(file[1]);
  }
  assert.deepEqual(
    expected.filter((file) => !covered.has(file) && !manual.has(file)),
    [],
    "Acceptance scripts missing from final CI",
  );
});

/** A script's own list as it writes it: the keys of `{ a: …, b: … }`, or else its words. */
function listed(file, pattern) {
  const list = pattern.exec(read(file))?.[1];
  assert.ok(list, `${file} has no list like ${pattern}`);
  return list.match(list.includes(":") ? /\w+(?=:)/gu : /\w+/gu);
}

// A suite too long for one step runs in parts, and each engine in a step of its own. A step that is
// not there checks nothing and says nothing, so the suites' own lists say which there must be.
test("every part of a suite runs, in every engine the suite knows", () => {
  const runs = new Set(
    [...ci.matchAll(/^ *(?:run: )?pnpm --filter @ghost\/(\S+ .+)$/gmu)].map(([, run]) => run),
  );
  const steps = [];

  assert.deepEqual(
    readdirSync(resolve(root, scripts)).filter(
      (file) =>
        /^check-.*\.mjs$/u.test(file) &&
        /\bpart: \{ type: "string" \}/u.test(read(`${scripts}/${file}`)),
    ),
    ["check-chat.mjs", "check-fixture-suite.mjs", "check-settings.mjs"],
    "A suite in parts is not looked at here",
  );
  for (const suite of ["chat", "settings"]) {
    const file = `${scripts}/check-${suite}.mjs`;
    for (const engine of listed(file, /engines: \{ type: "string", default: "(.+?)"/u))
      for (const part of listed(file, /!\[(.+?)\]\.includes\(values\.part\)/u))
        steps.push(`desktop check:${suite} --engines ${engine} --part ${part}`);
  }
  const fixtures = `${scripts}/check-fixture-suite.mjs`;
  for (const part of listed(fixtures, /^const PARTS = \{(.+)\};$/mu))
    steps.push(`desktop exec node scripts/check-fixture-suite.mjs --part ${part}`);

  // An engine's website checks run in halves, or both in one step that names none.
  const website = "apps/web/tests/browser.mjs";
  for (const engine of listed(website, /^const ENGINES = \{(.+)\};$/mu)) {
    const both = `web test:browser ${engine}`;
    if (runs.has(both)) continue;
    for (const half of listed(website, /^const HALVES = \{([\s\S]+?)^\};$/mu))
      steps.push(`${both} ${half}`);
  }
  // The remote page's run in the engines the Macs have, unless a step names others.
  const page = "apps/web/tests/remote-ui.mjs";
  const macs = listed(page, /process\.argv\.slice\(2\) : \[(.+)\];$/mu);
  steps.push("web exec node tests/remote-ui.mjs");
  for (const engine of listed(page, /^const engines = \{(.+)\};$/mu))
    if (!macs.includes(engine)) steps.push(`web exec node tests/remote-ui.mjs ${engine}`);

  assert.deepEqual(
    steps.filter((step) => !runs.has(step)),
    [],
    "Parts missing from final CI",
  );

  // Together the parts are the suite's whole list of checks: each begins where one ends.
  const ranges = [...read(fixtures).matchAll(/\d: \[(\d+), (\d+|Infinity)\]/gu)];
  assert.deepEqual(
    [...ranges.map(([, from]) => from), "Infinity"],
    ["0", ...ranges.map(([, , to]) => to)],
    "A check is in no part of the fixture suite",
  );
});

// A step waits for its group by name, so one that no machine has would never run.
test("every group of browser checks has its machine", () => {
  const body = /\n {2}browser:\n([\s\S]*?)(?=\n {2}[\w-]+:\n)/u.exec(ci)?.[1] ?? "";
  const list = /\n {8}group:\n((?: {10}- [\w-]+\n)+)/u.exec(body)?.[1] ?? "";
  const waited = [...body.matchAll(/matrix\.group == '([\w-]+)'/gu)].map(([, group]) => group);
  assert.deepEqual([...new Set(waited)].sort(), (list.match(/[\w-]{2,}/gu) ?? []).sort());
});

test("browser gates have explicit deadlines and retain standalone evidence", () => {
  for (const step of ci.split(/\n {6}- name:/u).slice(1)) {
    // Match individual command lines: a step can include the next job's metadata,
    // which makes a nested multiline wildcard backtrack on unrelated run blocks.
    if (
      !step
        .split(/\r?\n/u)
        .some((line) =>
          /^[ \t]*(?:run:[ \t]*)?pnpm --filter @ghost\/(?:desktop|web) (?:check:|exec node scripts\/check-|test:browser)/u.test(
            line,
          ),
        )
    )
      continue;
    const deadline = Number(/timeout-minutes: (\d+)\b/u.exec(step)?.[1]);
    const maximum = step.includes("node scripts/check-layout.mjs") ? 20 : 15;
    assert.ok(
      deadline >= 1 && deadline <= maximum,
      `Browser step needs a bounded deadline: ${step.split("\n")[0]}`,
    );
  }
  for (const artifact of [
    "setup-browser",
    "setup-actions-browser",
    "sidebar-footer-browser",
    "chat-auth-browser",
  ]) {
    assert.ok(ci.includes(`target/${artifact}`), `Missing browser evidence: ${artifact}`);
  }
});

// A Mac that got stuck in the download took the job's 45 minutes with it (26 December 2026).
test("no workflow installs browsers but by the script that ends a stuck download", () => {
  const files = readdirSync(resolve(root, ".github/workflows")).filter((name) =>
    name.endsWith(".yml"),
  );
  const texts = files.map((name) => [name, read(`.github/workflows/${name}`)]);
  assert.deepEqual(
    texts.filter(([, text]) => text.includes("playwright install")).map(([name]) => name),
    [],
  );
  assert.ok(texts.some(([, text]) => text.includes(".github/scripts/install-browsers.sh")));
});

test("the app is local-only: no account crate, feature, encrypted store or API build remains", () => {
  const workspace = read("Cargo.toml");
  assert.doesNotMatch(workspace, /aura-sync|apps\/api/u);
  assert.doesNotMatch(read("crates/ghost-core/Cargo.toml"), /account-sync|sqlcipher|aura-sync/u);
  assert.doesNotMatch(
    read("apps/desktop/src-tauri/Cargo.toml"),
    /account-sync|aura-sync|deep-link/u,
  );
  assert.doesNotMatch(read("Cargo.lock"), /name = "openssl-src"/u);
  assert.doesNotMatch(ci, /sqlcipher|account-sync|@ghost\/api|@auracode\/api|encrypted_storage/u);
  for (const workflow of [ci, build, read(".github/workflows/publish.yml")])
    assert.doesNotMatch(workflow, /select-native-perl|vendored OpenSSL/u);
  // The checkpoint comparison keeps its own job, on the systems its baseline supports.
  assert.match(ci, /checkpoint-benchmarks:[\s\S]*?os: \[macos-26-intel, windows-2025\]/u);
});

// GitHub's arm64 pool dropped 2 of CI's 15 macOS jobs for capacity on 7 December 2026; the Intel
// pool queues them instead (ci.yml says more). Comments may still name the arm64 label.
test("CI uses supported Intel macOS runners without changing universal packaging", () => {
  const uncommented = ci.replace(/#.*$/gmu, "");
  const labels = [...uncommented.matchAll(/\bmacos-26(?:-intel)?\b/gu)].map((match) => match[0]);
  assert.ok(labels.length > 0);
  assert.ok(labels.every((label) => label === "macos-26-intel"));
  assert.match(build, /os: macos-26\s+target: universal-apple-darwin/u);
});

// Five macOS jobs run at once per account: the browser and layout matrices take two machines each,
// so the macOS Rust job, the longest, never waits behind them.
test("the browser and layout matrices leave a macOS machine for the Rust job", () => {
  for (const job of ["browser", "layout"]) {
    const body = new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n)`, "u").exec(ci)?.[1];
    assert.ok(body, `Missing job ${job}`);
    assert.match(body, /runs-on: macos-26-intel\n/u);
    assert.match(body, /max-parallel: 2\n/u);
  }
  // Only the browser checks and the macOS Rust build need a Mac.
  for (const job of ["static", "web", "bindings-parity"]) {
    const body = new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n|$)`, "u").exec(ci)?.[1];
    assert.match(body ?? "", /runs-on: ubuntu-/u, `${job} runs on Linux`);
  }
});

// Branch runs only read main's Rust cache (rust-cache.yml), whose key and folders must match.
test("CI's Rust job, Check and the cache workflow share one Rust cache that only main saves", () => {
  const warm = read(".github/workflows/rust-cache.yml");
  const check = read(".github/workflows/check.yml");
  // The first Rust cache step in the text given, with its settings.
  const cacheStep = (text) =>
    /uses: Swatinem\/rust-cache@[^\n]*\n\s+with:\n((?:\s{10}.*\n)+)/u.exec(text)?.[1] ?? "";
  const folders = (step) => /workspaces: \|\n((?:\s{12}.*\n)+)/u.exec(step)?.[1];
  const rust = ci.slice(ci.indexOf("\n  rust:\n"));
  for (const step of [cacheStep(rust), cacheStep(check), cacheStep(warm)]) {
    assert.match(step, /shared-key: ci\n/u);
    assert.equal(folders(step), folders(cacheStep(rust)));
  }
  for (const step of [cacheStep(rust), cacheStep(check)])
    assert.match(step, /save-if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}/u);
  const env = (workflow) => /\nenv:\n((?:\s{2}.*\n)+)/u.exec(workflow)?.[1];
  assert.equal(env(warm), env(ci));
  assert.equal(env(check), env(ci));
  assert.match(warm, /os: \[macos-26-intel, windows-2025\]/u);
  assert.match(warm, /if: github\.ref == 'refs\/heads\/main'/u);
});

test("unsigned packages use exact bindings and need no release secret or updater artifact", () => {
  const bindings = build.indexOf('export-bindings.sh check "$RUNNER_TEMP/bindings-build"');
  const bundle = build.indexOf('pnpm --filter @ghost/desktop bundle --target "$BUNDLE_TARGET"');
  assert.ok(
    bindings >= 0 && bundle > bindings,
    "Check exact generated bindings before bundling the frontend",
  );
  assert.doesNotMatch(
    build,
    /--signed-updater|secrets\.|TAURI_SIGNING_PRIVATE_KEY|GHOST_UPDATER_PUBLIC_KEY/u,
  );
  assert.match(build, /APPLE_SIGNING_IDENTITY=-/u);
  for (const target of [
    "universal-apple-darwin",
    "x86_64-pc-windows-msvc",
    "aarch64-pc-windows-msvc",
  ]) {
    assert.ok(build.includes(`target: ${target}`), `Missing acceptance bundle ${target}`);
  }
  const config = JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json"));
  assert.ok(
    !config.bundle.createUpdaterArtifacts,
    "Unsigned bundles must not require updater signing",
  );
  assert.equal(config.bundle.windows.signCommand, undefined);
  assert.equal(config.bundle.macOS.signingIdentity, undefined);
});

test("the Linux packages are installed on a fresh Linux before anybody gets them", () => {
  for (const [name, workflow] of [
    ["Build", build],
    ["Publish", read(".github/workflows/publish.yml")],
  ]) {
    const bundle = workflow.indexOf("pnpm --filter @ghost/desktop bundle ");
    const fresh = workflow.indexOf("bash .github/scripts/test-linux-packages.sh");
    const upload = workflow.indexOf("actions/upload-artifact@", bundle);
    assert.ok(bundle > 0 && fresh > bundle && upload > fresh, name);
  }
  // The speech engine links a BLAS library where the build machine has one, unless it is told not to.
  assert.match(read(".cargo/config.toml"), /-DTRANSCRIBE_USE_SYSTEM_BLAS=OFF/u);
});

test("only the main Mac release job can request Apple credentials and attest notarization", () => {
  const publish = read(".github/workflows/publish.yml");
  const [before, rest] = publish.split("\n  macos:\n");
  const [mac, after] = rest.split("\n  publish:\n");
  assert.doesNotMatch(
    [before, after, ci, build].join("\n"),
    /secrets\.APPLE_|environment: apple-signing/u,
  );
  assert.match(mac, /if: github\.ref == 'refs\/heads\/main' && needs\.plan\.outputs\.publish/u);
  assert.match(mac, /environment: apple-signing/u);
  assert.doesNotMatch(mac, /APPLE_SIGNING_IDENTITY=-|--no-sign|--no-staple/u);
  const compile = mac.indexOf("bundle --no-bundle");
  const credential = mac.indexOf("APPLE_CERTIFICATE:");
  const bundle = mac.indexOf("exec node scripts/disk-image.mjs bundle");
  const verify = mac.indexOf("bash .github/scripts/verify-macos.sh");
  assert.ok(compile > 0 && credential > compile && bundle > credential);
  assert.ok(verify > bundle && mac.indexOf("*upload") > verify);
  assert.match(after, /needs: \[plan, bundle, macos\]/u);
  assert.match(after, /RELEASE_MACOS_NOTARIZED: "true"/u);
});

test("Windows uses a pinned external bridge, matching runtime and separate evidence", () => {
  assert.match(ci, /cargo install tauri-driver --version 2\.1\.0 --locked/u);
  assert.match(ci, /prepare-webdriver\.ps1 -OutputDirectory/u);
  assert.match(
    ci,
    /EXPECTED_WEBVIEW_VERSION: \$\{\{ steps\.webdriver-native\.outputs\.webview_version \}\}/u,
  );
  const external = ci
    .split(/\n {6}- name:/u)
    .find((step) => step.includes("node .github/scripts/webdriver-smoke.mjs"));
  assert.ok(external, "The full-app WebDriver gate must not be replaced by embedded smoke");
  assert.match(external, /timeout-minutes: 8/u);
  assert.match(external, /target\/debug\/ghost\.exe/u);
  assert.match(ci, /path: \|\s+\$\{\{ runner\.temp \}\}\/webdriver-evidence/u);
  assert.match(ci, /node --test [^\n]*webdriver-smoke\.test\.mjs/u);
});
