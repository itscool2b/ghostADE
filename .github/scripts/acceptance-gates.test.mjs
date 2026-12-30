/** Verify the real final gate configuration without running hosted CI, agents or sign-in. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");
const workflows = readdirSync(resolve(root, ".github/workflows")).map((name) => [
  name,
  read(`.github/workflows/${name}`),
]);
const ci = read(".github/workflows/ci.yml");
const nightly = read(".github/workflows/nightly-mac.yml");
const build = read(".github/workflows/build.yml");

/** A workflow's jobs by their names, each as its text, without comments. */
function jobsOf(workflow) {
  const plain = workflow.replace(/(^|\s)#.*$/gmu, "$1");
  const jobs = plain.slice(plain.indexOf("\njobs:\n") + "\njobs:\n".length);
  return new Map(
    jobs
      .split(/^(?= {2}[\w-]+:\n)/mu)
      .map((job) => [/^ {2}([\w-]+):\n/u.exec(job)?.[1], job])
      .filter(([name]) => name),
  );
}

/** What a matrix goes through: `shard: [1, 2]`, or a list below its name. */
function through(job, name) {
  const [, flat, below] =
    new RegExp(`\\n {8}${name}:(?: \\[(.+)\\]|((?:\\s+- \\S+)+))\\n`, "u").exec(job) ?? [];
  return (flat ?? below)?.match(/[\w.-]*\w/gu) ?? [];
}

// Until 27 December 2026 a full run was twenty-one Mac jobs in a queue of five, two to three hours, and
// a pull request was merged on greens gathered from several runs of parts.
test("a full run waits for nothing of its own: twenty jobs at once, and one Mac of five is left", () => {
  const machines = [...jobsOf(ci)].flatMap(([name, body]) => {
    const systems = through(body, "os");
    const shares = through(body, "shard");
    const on = /\n {4}runs-on: (.+)\n/u.exec(body)?.[1];
    assert.ok(on, `${name} runs nowhere`);
    if (/^\$\{\{\s*matrix\.os\s*\}\}$/u.test(on)) return systems;
    return Array.from({ length: Math.max(1, shares.length) }, () => on);
  });
  // The last job starts when all others have ended.
  assert.ok(machines.length - 1 <= 20, `${machines.length - 1} jobs at once`);
  assert.equal(machines.filter((machine) => machine.startsWith("macos-")).length, 4);
});

test("the one job to look at before a merge needs every other, and takes nothing but success", () => {
  const jobs = jobsOf(ci);
  const [last, body] = [...jobs].at(-1);
  assert.equal(last, "all");
  assert.match(body, /\n {4}if: always\(\)\n/u);
  const needs = /\n {4}needs: \[(.+)\]\n/u.exec(body)?.[1].split(", ");
  assert.deepEqual(
    needs,
    [...jobs.keys()].filter((name) => name !== last),
  );
  assert.match(body, /all\(\.\[\]; \.result == "success"\)/u);
  // No job of a full run is left out on a condition: that would look like a run of all of them.
  for (const [name, job] of jobs) if (name !== last) assert.doesNotMatch(job, /^ {4}if:/mu, name);
});

// browser-checks.mjs works out by itself which checks a share is, and its own test holds it to every
// check there is. Here it is that every share has a machine.
test("every share of the browser checks has its machine", () => {
  const jobs = jobsOf(ci);
  for (const [name, system] of [
    ["browser", "linux"],
    ["browser-mac", "mac"],
  ]) {
    const job = jobs.get(name);
    const shares = through(job, "shard");
    assert.deepEqual(
      shares,
      shares.map((_, at) => String(at + 1)),
    );
    assert.match(
      job,
      new RegExp(
        `SHARE: --on ${system} --shard \\$\\{\\{ matrix\\.shard \\}\\}/${shares.length}\\n`,
        "u",
      ),
    );
    assert.match(job, new RegExp(`\\(\\$\\{\\{ matrix\\.shard \\}\\} of ${shares.length}\\)`, "u"));
    // Both go through the same steps.
    assert.match(job, /steps: [&*]browser-steps\n/u);
  }
  assert.match(jobs.get("browser"), /pnpm --filter @ghost\/desktop checks \$SHARE\n/u);
  // What a run checks in WebKit on Linux, a night checks on Macs.
  const night = jobsOf(nightly).get("browser");
  const shares = through(night, "shard").length;
  assert.ok(shares > 0 && shares < 5, "a night leaves one Mac free");
  assert.ok(
    night.includes(`checks --on linux --engines webkit --shard \${{ matrix.shard }}/${shares}\n`),
  );
});

test("every job of every workflow has a deadline", () => {
  for (const [file, text] of workflows)
    for (const [name, job] of jobsOf(text))
      if (!/^ {4}uses:/mu.test(job))
        assert.match(job, /^ {4}timeout-minutes: \S/mu, `${file}: ${name}`);
});

// A Mac that got stuck in the download took the job's 45 minutes with it (26 December 2026).
test("no workflow installs browsers but by the script that ends a stuck download", () => {
  assert.deepEqual(
    workflows.filter(([, text]) => text.includes("playwright install")).map(([name]) => name),
    [],
  );
  assert.ok(workflows.some(([, text]) => text.includes(".github/scripts/install-browsers.sh")));
});

test("the app is local-only: no account crate, feature, encrypted store or API build remains", () => {
  const workspace = read("Cargo.toml");
  assert.doesNotMatch(workspace, /aura-sync|apps\/api/u);
  assert.doesNotMatch(read("crates/ghost-core/Cargo.toml"), /account-sync|sqlcipher|aura-sync/u);
  assert.doesNotMatch(
    read("apps/desktop/src-tauri/Cargo.toml"),
    /account-sync|aura-sync|deep-link/u,
  );
  // Only the static Linux server needs its own build of OpenSSL.
  assert.doesNotMatch(
    read("apps/desktop/src-tauri/Cargo.toml"),
    /openssl-src|native-tls.*vendored/u,
  );
  const server = read("crates/ghost-serve/Cargo.toml");
  assert.match(
    server,
    /\[target\.'cfg\(target_env = "musl"\)'\.dependencies\]\s+native-tls = .*"vendored"/u,
  );
  assert.doesNotMatch(server.split("[target.")[0], /vendored/u);
  assert.doesNotMatch(ci, /sqlcipher|account-sync|@ghost\/api|@auracode\/api|encrypted_storage/u);
  for (const workflow of [ci, build, read(".github/workflows/publish.yml")])
    assert.doesNotMatch(workflow, /select-native-perl|vendored OpenSSL/u);
  // The checkpoint comparison has a workflow of its own, on the systems its baseline supports.
  assert.match(
    read(".github/workflows/checkpoint-benchmarks.yml"),
    /os: \[macos-26-intel, windows-2025\]/u,
  );
});

// GitHub's arm64 pool dropped 2 of CI's 15 macOS jobs for capacity on 7 December 2026; the Intel
// pool queues them instead (ci.yml says more). Comments may still name the arm64 label.
test("CI and the nights use Intel Macs, and the universal package keeps its arm64 one", () => {
  for (const workflow of [ci, nightly]) {
    const labels = [...jobsOf(workflow).values()].join("").match(/\bmacos-[\w-]+/gu) ?? [];
    assert.ok(labels.length > 0);
    assert.deepEqual([...new Set(labels)], ["macos-26-intel"]);
  }
  assert.match(build, /os: macos-26\s+target: universal-apple-darwin/u);
});

// GitHub lets a branch restore its own caches and main's, never another branch's. By 27 December 2026
// copies of pnpm's store, one for each tag, had filled the 10 GB and pushed out Publish's builds.
test("only main keeps caches, and CI starts from the ones the caches workflow makes", () => {
  const warm = read(".github/workflows/rust-cache.yml");
  const rust = read(".github/actions/rust/action.yml");
  const texts = [
    ...workflows,
    ["the Rust action", rust],
    ["the JS action", read(".github/actions/js/action.yml")],
  ];
  for (const [file, text] of texts) {
    assert.doesNotMatch(text, /^\s+cache: (?:pnpm|npm|yarn)\b/mu, `${file} keeps a package store`);
    for (const [step] of text.matchAll(/uses: Swatinem\/rust-cache@[^\n]*\n(?:(?:\s{8,}.*)?\n)+/gu))
      assert.match(
        step,
        /save-if: \$\{\{ (?:github\.ref == 'refs\/heads\/main'|inputs\.save == 'true') \}\}/u,
        `${file} saves a Rust build on any branch`,
      );
    if (file !== "rust-cache.yml")
      assert.doesNotMatch(text, /save: "true"|uses: actions\/cache@/u, file);
  }

  // The same kinds on the same systems, with the same variables: those are in a cache's key.
  const jobs = jobsOf(ci);
  const made = jobsOf(warm).get("warm");
  assert.deepEqual(through(made, "kind"), ["tests", "app"]);
  for (const [name, kind] of [
    ["rust-tests", "tests"],
    ["rust-app", "app"],
  ]) {
    assert.deepEqual(through(jobs.get(name), "os"), through(made, "os"), name);
    assert.match(
      jobs.get(name),
      new RegExp(`uses: \\./\\.github/actions/rust\\n\\s+with:\\n\\s+cache: ${kind}\\n`, "u"),
    );
  }
  const env = (workflow) => /\nenv:\n((?:\s{2}.*\n)+)/u.exec(workflow)?.[1];
  assert.ok(env(ci));
  assert.equal(env(warm), env(ci));
  assert.equal(env(read(".github/workflows/check.yml")), env(ci));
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

test("Publish checks the signed Windows upgrade away from the signing runner", () => {
  const workflow = read(".github/workflows/publish.yml");
  const job = workflow.split("\n  windows-upgrade:\n")[1].split("\n  server:\n")[0];
  assert.ok(job.includes("needs: [plan, bundle]"));
  assert.ok(job.includes("contents: read"));
  assert.match(job, /publish-x86_64-pc-windows-msvc-\$\{\{ github\.sha \}\}/u);
  assert.match(job, /test-update-from-release\.ps1 .* -RequireSigned/u);
  assert.doesNotMatch(job, /secrets\.|id-token|contents: write/u);
  const script = read(".github/scripts/test-update-from-release.ps1");
  const signature = script.indexOf("Get-AuthenticodeSignature");
  assert.ok(signature > 0 && signature < script.indexOf("Start-Process"));
});

test("Publish tests, signs and uploads both standalone server architectures", () => {
  const publish = read(".github/workflows/publish.yml");
  const [server, rest] = publish.split("\n  server:\n")[1].split("\n  macos:\n");
  for (const target of ["x86_64-unknown-linux-musl", "aarch64-unknown-linux-musl"]) {
    assert.ok(server.includes(`target: ${target}`));
  }
  const build = server.indexOf("cargo build --locked --release");
  const pack = server.indexOf("bash .github/scripts/package-server.sh");
  const test = server.indexOf("node --test .github/scripts/server-install.test.mjs");
  const secrets = server.indexOf("TAURI_SIGNING_PRIVATE_KEY:");
  const sign = server.indexOf('tauri signer sign --app-version "$BUILD_VERSION"');
  const upload = server.indexOf("uses: actions/upload-artifact@");
  assert.ok(
    build > 0 && pack > build && test > pack && secrets > test && sign > secrets && upload > sign,
  );
  assert.ok(server.includes("path: target/server/ghost-serve_*.tar.gz*"));
  assert.ok(rest.includes("needs: [plan, bundle, server, macos, windows-upgrade]"));
  assert.ok(rest.includes("apps/web/public/server-release.txt"));
  assert.match(rest, /ghost-release -- verify.*?gh release create/su);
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
  assert.match(after, /needs: \[plan, bundle, server, macos, windows-upgrade\]/u);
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
