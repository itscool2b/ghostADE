import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { counted } from "../app/counted.ts";
import { draw } from "../app/home/flight.ts";

const root = new URL("../build/client/", import.meta.url);
const site = "https://onghost.dev";
const sitemapPaths = ["", "download", "changelog", "privacy", "terms", "third-party-notices"];
const indexable = [...sitemapPaths, "plus"];
const noindex = ["remote", "admin", "plus/done", "404"];
const allPages = [...indexable, ...noindex];

function pageHtml(path) {
  return readFile(new URL(path ? `${path}/index.html` : "index.html", root), "utf8");
}

async function pageHead(path) {
  const head = /<head>([\s\S]*?)<\/head>/.exec(await pageHtml(path))?.[1];
  assert.ok(head, `/${path} has a head`);
  return head;
}

/** The committed catalog: `{ release: null }` until installers are published, then one release. */
const { release } = JSON.parse(
  await readFile(new URL("../app/release-catalog.json", import.meta.url), "utf8"),
);

test("the wing is always drawn in plain numbers", () => {
  // An instant before a fold is finished its easing rounded past 1, and the rest of the wing was
  // not drawn. The first three are such instants.
  const arriving = [0.859999958, 0.85999993, 0.859999916];
  for (let i = 0; i <= 300; i++) arriving.push(i / 300);
  const drawings = [
    ...arriving.map((drawn) => [2, { drawn }]),
    ...arriving.map((_, i) => [2.3 + i / 12, { rolls: [{ at: 9, way: 1 }], take: i % 5 }]),
  ];
  for (const [time, flight] of drawings)
    for (const small of [{}, { heft: 2, sheds: false }])
      for (const [part, line] of Object.entries(draw(time, { ...flight, ...small })))
        assert.match(line, /^[MLlQqtZz\d .-]*$/, `${part} at ${time}, drawn ${flight.drawn ?? 1}`);
});

test("only this repository's current and earlier release URLs go through the counter", () => {
  const asset = "v0.28.2/Ghost_0.28.2_x64-setup.exe";
  for (const repo of ["ghostADE", "ghost", "o7", "auracode"]) {
    const url = `https://github.com/itscool2b/${repo}/releases/download/${asset}`;
    assert.equal(counted(url), `/get/${asset}`);
  }
  for (const repo of ["someone/ghostADE", "itscool2b/ghostADE-fork"]) {
    const url = `https://github.com/${repo}/releases/download/${asset}`;
    assert.equal(counted(url), url);
  }
});

/**
 * The Worker that serves the site embeds this folder and refuses a build it cannot plan
 * (apps/web-worker/src/manifest.rs, `walk` and `mime`). That check runs only in the deploy's Wasm
 * build, so its rules are mirrored here: #126's first build failed there on a chunk Vite had named
 * `__changelog-….js`.
 */
test("every built file is one the website Worker accepts", async () => {
  const served = /\.(?:js|css|json|txt|md|xml|svg|png|jpe?g|webp|ico|woff2?)$|(?:^|\/)index\.html$/;
  const folder = fileURLToPath(root);
  const files = (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .filter((path) => path !== "_headers" && path !== "__spa-fallback.html");
  assert.ok(files.length > 20 && files.length <= 1024, `${files.length} files`);
  for (const path of files) {
    assert.ok(
      path.split("/").every((part) => part !== "" && !/^[._]/.test(part)),
      `${path}: no part of a path may start with "." or "_"`,
    );
    assert.match(path, /^[A-Za-z0-9/_.-]+$/, `${path}: unsupported character`);
    assert.ok(path !== "api" && !path.startsWith("api/"), `${path}: reserved for the relay`);
    assert.match(path, served, `${path}: unsupported file type`);
  }
});
test("public pages are prerendered dark, whole without JavaScript", async () => {
  for (const path of [
    "",
    "download/",
    "privacy/",
    "terms/",
    "changelog/",
    "plus/",
    "plus/done/",
    "third-party-notices/",
    "404/",
  ]) {
    const html = await readFile(new URL(`${path}index.html`, root), "utf8");
    // The site is always dark: pinned on the root, so the shared tokens never turn light, and
    // the browser is told the page has one scheme.
    assert.match(html, /<html[^>]*data-theme="dark"/, path);
    assert.match(html, /<meta name="color-scheme" content="dark"/, path);
    assert.doesNotMatch(html, /prefers-color-scheme: light/, path);
    assert.match(html, /<main/);
    assert.match(html, /<h1/);
  }
  // The remote page wears the paired computer's own theme, so nothing is pinned there.
  const remote = await readFile(new URL("remote/index.html", root), "utf8");
  assert.doesNotMatch(remote, /<html[^>]*data-theme=/);
  assert.match(remote, /<meta name="color-scheme" content="dark light"/);
  const downloads = await readFile(new URL("download/index.html", root), "utf8");
  // Beside its title the page has a drawing made by hand, and the wing flies in it.
  assert.match(
    downloads,
    /<div class="page-art" aria-hidden="true"><div class="flown install-art"><span class="boil sketch download-sketch" data-boil="always"/,
  );
  assert.match(downloads, /macOS/);
  assert.match(downloads, /Windows/);
  assert.match(downloads, /Linux/);
  if (release) {
    // Published: every installer is linked beside its checksum, and nothing says otherwise.
    assert.equal(release.downloads.length, 6);
    for (const download of release.downloads) {
      assert.ok(downloads.includes(`href="${counted(download.url)}"`), download.file);
      assert.ok(downloads.includes(download.sha256), download.file);
      assert.match(
        download.url,
        /^https:\/\/(github\.com\/itscool2b\/ghostADE\/releases\/download|download\.onghost\.dev)\//,
      );
    }
    assert.ok(downloads.includes(`href="${release.checksums_url}"`));
    assert.doesNotMatch(downloads, /Not published|Installer coming soon/);
    // A build without an updater signature says it never updates itself; one with it says it
    // does. Either way, without a publisher's signature the page says how each system treats it.
    const never = /These installers are unsigned and do not update themselves/;
    const itself = /Once installed, Ghost updates itself/;
    if (release.signed) assert.doesNotMatch(downloads, never);
    else assert.match(downloads, never);
    if (release.publisher_signed === true) {
      assert.doesNotMatch(downloads, /Run anyway/);
      assert.doesNotMatch(downloads, itself);
    } else {
      if (release.signed) assert.match(downloads, itself);
      if (release.windows_signed === true) {
        assert.doesNotMatch(downloads, /Run anyway|no publisher signature/);
        assert.match(downloads, /Digital Signatures/);
      } else {
        assert.match(downloads, /Run anyway/);
        assert.doesNotMatch(downloads, /Windows installers are signed/);
      }
      if (release.macos_notarized === true) {
        assert.match(downloads, /drag Ghost into Applications/);
        assert.doesNotMatch(downloads, /Open Anyway|Apple has not notarized/);
      } else {
        if (release.signed) assert.match(downloads, /Apple has not notarized/);
        assert.match(downloads, /Open Anyway/);
      }
      assert.match(downloads, /sudo apt install/);
    }
  } else {
    assert.match(downloads, /Not published/);
    assert.doesNotMatch(downloads, /href="[^"]+\.(exe|dmg)"/);
    assert.doesNotMatch(downloads, /These installers are unsigned/);
    assert.doesNotMatch(downloads, /Ghost updates itself/);
  }
  const home = await readFile(new URL("index.html", root), "utf8");
  if (release?.version === "0.29.1") {
    assert.doesNotMatch(home, /data-preview="models"/);
  }
  if (release?.version === "0.29.2") {
    assert.match(
      home,
      /data-preview="models">.*?Model list updates.*?href="\/changelog#change-304"/s,
    );
  }
  // Only the first chat loads eagerly. Sixteen have a narrow variant with its own aspect ratio.
  assert.doesNotMatch(home, /<canvas|class="hw"/);
  const pictures = [...home.matchAll(/<img ([^>]*)>/g)].map((match) => match[1]);
  assert.equal(pictures.length, 27);
  assert.equal((home.match(/<source media="\(max-width: 767px\)"/g) ?? []).length, 16);
  for (const [i, picture] of pictures.entries()) {
    assert.match(picture, /src="\/product\/[a-z]+(?:-[a-z]+)*\.webp" width="\d+" height="\d+"/);
    assert.match(picture, i === 0 ? /loading="eager".*fetchPriority="high"/i : /loading="lazy"/);
    // The chat again for three more agents, the menu whose names are the page's own radios, and
    // the five releases' windows repeat the adjacent content.
    assert.match(
      picture,
      [2, 3, 4, 5, 15, 16, 17, 18, 19].includes(i) ? /alt=""/ : /alt="[^"]{30,}"/,
    );
  }
  assert.match(home, /class="handoff-window before-after".*?handoff-detail.webp/s);
  // Whoever can take the chat's next turn is a radio, and has a picture of the chat with them.
  const next = [...home.matchAll(/<input type="radio" name="next"[^>]*value="([a-z-]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(next, ["claude-code", "codex", "cursor", "opencode", "pi"]);
  for (const agent of next.slice(1))
    assert.match(home, new RegExp(`product/handoff-${agent}\\.webp`));
  assert.match(home, /Turn on Software Factory in Settings under Experiments/);
  assert.match(home, /Ghost for iPhone/);
  assert.match(home, /Ghost, Void, Bone, Obsidian, Moss and Orchid/);
  assert.match(home, /<h1 id="hero-title" class="hero-title">Many agents.<br\/> One window.<\/h1>/);
  assert.equal((home.match(/class="story-grid"/g) ?? []).length, 3);
  assert.doesNotMatch(home, /hero-perch|plate-flood|data-flood|data-blend/);
  const archive = await readFile(new URL("changelog/index.html", root), "utf8");
  const links = [...home.matchAll(/href="\/changelog#(change-\d+)"/g)];
  assert.equal(links.length, (home.match(/class="release" data-preview=/g) ?? []).length);
  assert.ok(links.length >= 3, `${links.length} releases`);
  for (const [, id] of links) assert.ok(archive.includes(`id="${id}"`), id);
  assert.match(home, /role="radiogroup" aria-label="Agents Ghost runs"/);
  const bands = [...home.matchAll(/<div class="candidate" data-stage="([a-z-]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(bands, [
    "claude-code",
    "codex",
    "pi",
    "antigravity",
    "cursor",
    "grok",
    "opencode",
    "oh-my-pi",
    "hermes",
    "generic",
  ]);
  assert.equal((home.match(/type="radio" name="agent"/g) ?? []).length, 10);
  // One agent, the chat's next turn, the newest release and one view.
  assert.equal((home.match(/<input[^>]*type="radio"[^>]*checked=""/g) ?? []).length, 4);
  assert.equal((home.match(/name="frame"/g) ?? []).length, 4);
  assert.match(home, /Any agent that speaks ACP/);
  assert.doesNotMatch(home, /spectrum|feat-progress|class="band"/);
  assert.deepEqual(
    [...home.matchAll(/data-model="([a-z]+)"/g)].map((m) => m[1]),
    ["game"],
  );
  const parts = [...home.matchAll(/<div class="feature-option" data-id="([a-z]+)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(parts, [
    "browser",
    "terminal",
    "changes",
    "project",
    "environment",
    "dashboard",
    "appearance",
  ]);
  assert.equal((home.match(/name="workspace"/g) ?? []).length, 7);
  assert.doesNotMatch(home, /class="notation"|explore-controller/);
  assert.equal(
    (home.match(/<span class="boil sketch thread-sketch" data-boil="always"/g) ?? []).length,
    2,
  );
  assert.doesNotMatch(home, /cinematic/);
  assert.equal((home.match(/<article class="trust-card"/g) ?? []).length, 3);
  assert.equal(
    (home.match(/<div class="trust-art" data-zone="" aria-hidden="true">/g) ?? []).length,
    3,
  );
  assert.match(home, /Bring your agents together/);
  // Each system's glyph is drawn by hand too.
  assert.equal((home.match(/<span class="boil get-glyph" data-boil="hover"/g) ?? []).length, 3);
  assert.match(home, /<section class="wrap faq" id="faq"/);
  assert.equal((home.match(/<div class="faq-group"/g) ?? []).length, 3);
  assert.equal((home.match(/<details class="faq-item"/g) ?? []).length, 10);
  // You bring your own subscription: the hero says it, whole without scripts, and the FAQ explains.
  assert.match(home, /class="byo"/);
  assert.match(home, /Can I use my own subscription\?/);
  assert.equal((home.match(/<details class="expand"/g) ?? []).length, 7);
  // No label stands over a heading (no eyebrows): from the start of each part to its heading there
  // is only markup, the hairline that opens a section included.
  const headings = [...home.matchAll(/<h2 /g)].map((match) => match.index);
  assert.equal(
    headings.length,
    9,
    "three product stories, shipped, four detailed sections and download",
  );
  for (const at of headings) {
    const start = Math.max(home.lastIndexOf("<section", at), home.lastIndexOf("<article", at));
    assert.equal(
      home
        .slice(start, at)
        .replace(/<[^>]*>/g, "")
        .trim(),
      "",
      home.slice(at, at + 60),
    );
  }
  // Headings are in one ink: a second sentence is a line of its own, never a second colour.
  assert.doesNotMatch(home, /class="[^"]*\btone\b/);
  assert.match(
    home,
    /<h2 id="games-title" class="title" data-reveal="words">.*?<span class="title-line">/,
  );
  assert.match(home, /class="scene-art" data-model="game"/);
  assert.match(home, /class="boil scene-drawing"[^>]*aria-hidden="true"/);
  assert.equal((home.match(/<ul class="spec"[^>]*>/g) ?? []).length, 2);
});
test("the drawn app wears the desktop's Void dark palette", async () => {
  const site = await readFile(new URL("../app/styles/base.css", import.meta.url), "utf8");
  const graphite = new URL("../../../packages/ui/src/graphite/", import.meta.url);
  const themes = await readFile(new URL("themes.css", graphite), "utf8");
  const palette = themes.split(':root[data-palette="void"][data-theme="dark"] {')[1].split("}")[0];
  const tokens = palette + (await readFile(new URL("tokens.css", graphite), "utf8"));
  const first = (css, name) => new RegExp(`^\\s*${name}:\\s*([^;]+);`, "m").exec(css)?.[1];
  const same = {
    "--m-ink": "--g-fg-1",
    "--m-on-ink": "--g-on-light",
    "--m-window": "--g-window",
    "--m-surface": "--g-glass-layer",
    "--m-raised": "--g-glass-pop",
    "--m-code": "--g-code-bg",
    "--m-line": "--g-line",
    "--m-rim": "--g-glass-rim",
    "--m-rim-strong": "--g-glass-rim-strong",
    "--m-fg-3": "--g-fg-3",
    "--m-fill": "--g-glass-control",
    "--m-fill-hover": "--g-glass-control-hover",
    "--m-card": "--g-glass-card",
    "--m-selected": "--g-glass-selected",
    "--m-paper-ink": "--g-fg-1",
    "--m-green": "--g-green",
    "--m-red": "--g-red",
    "--m-add-bg": "--g-diff-add-line",
    "--m-del-bg": "--g-diff-del-line",
    "--m-amber": "--g-warning",
    "--m-amber-bg": "--g-warning-tint",
    "--s-green": "--g-green",
    "--s-red": "--g-red",
  };
  assert.equal(first(site, "--s-bg"), "#000000");
  for (const [ours, theirs] of Object.entries(same)) {
    assert.ok(first(tokens, theirs), theirs);
    assert.equal(first(site, ours), first(tokens, theirs), `${ours} is the desktop's ${theirs}`);
  }
  // The ink as channels, for the site's own alphas.
  const channels = (hex) =>
    [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(" ");
  assert.equal(first(site, "--m-k"), channels(first(tokens, "--g-fg-1")));
});
test("the illustrations keep desktop accents except for the two neutral ink substitutions", async () => {
  const graphite = new URL("../../../packages/ui/src/graphite/", import.meta.url);
  const site = await readFile(new URL("../app/styles/base.css", import.meta.url), "utf8");
  const themes = await readFile(new URL("themes.css", graphite), "utf8");
  const tokens = await readFile(new URL("tokens.css", graphite), "utf8");
  /** The custom properties set in the first block whose selector is `selector`. */
  const block = (css, selector) => {
    const start = css.indexOf(`\n${selector} {`);
    assert.ok(start >= 0, selector);
    const body = css.slice(start, css.indexOf("\n}", start));
    return Object.fromEntries(
      [...body.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)].map(([, name, value]) => [name, value]),
    );
  };
  const stages = {
    "claude-code": block(themes, ':root[data-palette="claude"][data-theme="dark"]'),
    codex: block(themes, ':root[data-palette="codex"][data-theme="dark"]'),
    pi: block(themes, ':root[data-palette="pi"][data-theme="dark"]'),
    antigravity: block(themes, ':root[data-palette="antigravity"][data-theme="dark"]'),
    cursor: block(themes, ':root[data-palette="cursor"][data-theme="dark"]'),
    grok: block(themes, ':root[data-palette="grok"][data-theme="dark"]'),
    opencode: block(themes, ':root[data-palette="opencode"][data-theme="dark"]'),
    "oh-my-pi": block(themes, ':root[data-palette="oh_my_pi"][data-theme="dark"]'),
    hermes: block(themes, ':root[data-palette="hermes"][data-theme="dark"]'),
    generic: block(tokens, ":root"),
  };
  for (const [stage, desktop] of Object.entries(stages)) {
    const ours = block(site, `[data-stage="${stage}"]`);
    const accent =
      stage === "pi"
        ? "var(--s-art-strong)"
        : stage === "hermes"
          ? "var(--s-faint)"
          : desktop["--g-primary"];
    assert.deepEqual(ours, { "--st-accent": accent }, stage);
  }
  // The page's colours are those same accents, one each (base.css, --c-*): a spot is its agent's.
  const colours = {
    clay: "claude-code",
    ice: "codex",
    lavender: "antigravity",
    periwinkle: "cursor",
    bone: "grok",
    phosphor: "opencode",
    pink: "oh-my-pi",
  };
  const page = block(site, ":root");
  for (const [name, stage] of Object.entries(colours))
    assert.equal(
      page[`--c-${name}`],
      block(site, `[data-stage="${stage}"]`)["--st-accent"],
      `--c-${name} is ${stage}'s colour`,
    );
});
test("the wing is drawn whole in the HTML, by the one hand, on every page", async () => {
  for (const path of indexable.concat("plus/done", "404")) {
    const html = await pageHtml(path);
    const wings = [...html.matchAll(/<svg class="wing" [^>]*>(.*?)<\/svg>/gs)].map(
      (match) => match[1],
    );
    // The footer's, and one in the drawing beside the title or in the hero.
    const drawn = ["privacy", "terms", "third-party-notices"].includes(path) ? 1 : 2;
    assert.ok(wings.length >= drawn, `/${path}: ${wings.length} wings`);
    for (const wing of wings) {
      assert.match(wing, /<path class="wing-body" d="M[^"]{400,}"/, `/${path}`);
      assert.match(wing, /<path class="wing-ink" d="M[^"]{2000,}"/, `/${path}`);
    }
    // No other wing stands beside it: neither the old outline nor the 3D one.
    assert.doesNotMatch(html, /boil-wing|wing-line|wing-outline/, `/${path}`);
    if (path) assert.doesNotMatch(html, /data-model=/, `/${path}`);
  }
});
test("each release on the home page carries the day CHANGELOG.md files it under", async () => {
  const home = await pageHtml("");
  const source = await readFile(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
  const filed = new Map();
  for (const day of source.split(/^## /m).slice(1))
    for (const [, pull] of day.matchAll(/\(\[#(\d+)\]\(https:/g)) filed.set(pull, day.slice(0, 10));
  const shown = home.split(/class="release" data-preview=/).slice(1);
  assert.ok(shown.length >= 3);
  for (const release of shown) {
    const pull = /href="\/changelog#change-(\d+)"/.exec(release)?.[1];
    assert.equal(/<time dateTime="([\d-]+)"/i.exec(release)?.[1], filed.get(pull), `#${pull}`);
  }
});
test("every picture of the app is in the build at the size the page gives it", async () => {
  const sizes = JSON.parse(
    await readFile(new URL("../app/product-images.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(Object.keys(sizes).sort(), [
    "annotations",
    "annotations-detail",
    "appearance",
    "browser",
    "changes",
    "chat",
    "chat-detail",
    "dashboard",
    "environment",
    "factory",
    "factory-detail",
    "factory-goal",
    "factory-goal-detail",
    "handoff",
    "handoff-codex",
    "handoff-codex-detail",
    "handoff-cursor",
    "handoff-cursor-detail",
    "handoff-detail",
    "handoff-opencode",
    "handoff-opencode-detail",
    "handoff-pi",
    "handoff-pi-detail",
    "models",
    "models-detail",
    "picker",
    "plan",
    "project",
    "remote",
    "remote-chat",
    "remote-chat-detail",
    "remote-done",
    "remote-window",
    "remote-window-detail",
    "remote-window-done",
    "remote-window-done-detail",
    "report",
    "report-detail",
    "routes",
    "routes-detail",
    "sidebar",
    "sidebar-detail",
    "team",
    "terminal",
    "window",
  ]);
  for (const [name, { width, height, parts = [] }] of Object.entries(sizes)) {
    const size = webpSize(await readFile(new URL(`product/${name}.webp`, root)));
    assert.deepEqual(size, { width, height }, name);
    // A part is a place in the picture, in hundredths of its width and its height.
    for (const [x, y, w, h] of parts)
      assert.ok(x >= 0 && y >= 0 && x + w <= 100 && y + h <= 100, name);
  }
  const home = await readFile(new URL("index.html", root), "utf8");
  for (const [, name, width, height] of home.matchAll(
    /<(?:img src|source media="[^"]+" srcSet)="\/product\/([a-z-]+)\.webp" width="(\d+)" height="(\d+)"/g,
  ))
    assert.deepEqual(
      [Number(width), Number(height)],
      [sizes[name]?.width, sizes[name]?.height],
      name,
    );
});
test("the changelog page lists every pull request in CHANGELOG.md, newest first", async () => {
  const source = await readFile(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
  const merged = [...source.matchAll(/^- .+ \(\[#(\d+)\]\(https:[^)]+\)\)\s*$/gm)].map((match) =>
    Number(match[1]),
  );
  assert.ok(merged.length > 100, "CHANGELOG.md was read");
  const html = await readFile(new URL("changelog/index.html", root), "utf8");
  // Each links its pull request in the public repository. React splits "#" and the number into
  // two text nodes.
  const shown = [
    ...html.matchAll(
      /<a class="change-pull" href="https:\/\/github\.com\/itscool2b\/ghostADE\/pull\/(\d+)"><span class="sr-only">Pull request <\/span>#(?:<!-- -->)?(\d+)<\/a>/g,
    ),
  ].map((match) => {
    assert.equal(match[1], match[2]);
    return Number(match[1]);
  });
  assert.deepEqual(shown, merged);
  const days = [...source.matchAll(/^## (\d{4}-\d{2}-\d{2})\s*$/gm)].map((match) => match[1]);
  assert.deepEqual(
    [...html.matchAll(/<time dateTime="(\d{4}-\d{2}-\d{2})"/gi)].map((match) => match[1]),
    days,
  );
});
test("each release and platform link lands on its entry", async () => {
  const home = await readFile(new URL("index.html", root), "utf8");
  for (const path of ["changelog", "download"]) {
    const destination = await readFile(new URL(`${path}/index.html`, root), "utf8");
    const anchors = [...home.matchAll(new RegExp(`href="/${path}#([^"]+)"`, "g"))].map(
      (match) => match[1],
    );
    if (path === "download") assert.equal(new Set(anchors).size, 3, path);
    else assert.ok(new Set(anchors).size >= 3, path);
    for (const anchor of anchors) assert.ok(destination.includes(`id="${anchor}"`), anchor);
  }
});
test("every page links the public repository from its header, menu and footer", async () => {
  for (const path of [
    "",
    "download/",
    "privacy/",
    "terms/",
    "changelog/",
    "plus/",
    "plus/done/",
    "third-party-notices/",
    "404/",
  ]) {
    const html = await readFile(new URL(`${path}index.html`, root), "utf8");
    const links = html.match(/href="https:\/\/github\.com\/itscool2b\/ghostADE"/g) ?? [];
    assert.ok(links.length >= 3, `${path}: ${links.length} links to the repository`);
    assert.match(
      html,
      /<a class="btn btn-quiet nav-github" href="https:\/\/github\.com\/itscool2b\/ghostADE">[\s\S]*?GitHub<\/a>/,
      path,
    );
  }
});
test("static CSP hashes every inline script block, including JSON-LD", async () => {
  const headers = await readFile(new URL("_headers", root), "utf8");
  assert.match(headers, /frame-ancestors 'none'/);
  assert.doesNotMatch(headers, /script-src[^;]*'unsafe-inline'/);
  // No page may be framed, by anything: no rule lifts the global X-Frame-Options, and every
  // frame-ancestors is 'none'.
  assert.match(headers, /^\/\*\n(?: {2}.*\n)* {2}X-Frame-Options: DENY\n/);
  assert.doesNotMatch(headers, /^ {2}! /m);
  for (const [, ancestors] of headers.matchAll(/frame-ancestors ([^;\n]*)/g))
    assert.equal(ancestors, "'none'");
  // The site loads no third-party script or frame, and frames nothing itself.
  const policy = /^ {2}Content-Security-Policy: (default-src [^\n]*)$/m.exec(headers)?.[1];
  assert.match(policy, /; frame-src 'none';/);
  assert.match(policy, /script-src 'self'(?: 'sha256-[A-Za-z0-9+/]+=*')*;/);
  assert.doesNotMatch(headers, /https?:\/\//);
  assert.ok(headers.split("\n").every((line) => line.length <= 2000));
  for (const path of allPages) {
    const html = await pageHtml(path);
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (!/\bsrc\s*=/.test(match[1]) && match[2])
        assert.ok(
          policy.includes(`'sha256-${createHash("sha256").update(match[2]).digest("base64")}'`),
          path,
        );
    }
  }
});

test("Ghost Plus describes both plans and has no links from pages served everywhere", async () => {
  const plus = await pageHtml("plus");
  const lead = /<p class="page-lead">([^<]+)<\/p>/.exec(plus)?.[1];
  // The numbers the site's Worker enforces (apps/web-worker/src/account.rs).
  assert.match(plus, /Connections at once<\/th><td>2<\/td><td>25<\/td>/);
  assert.match(
    lead,
    /Remote access is free for now\. From late January or early February 2027, more than 2 connections at once will need a paid plan\./,
  );
  assert.ok(plus.includes(`<meta name="description" content="${lead}"/>`));
  assert.match(plus, /free Ghost account gives you 25 connections at once/);
  assert.match(plus, /\$5/);
  assert.match(plus, /\$48 a year/);
  // Beside its title, the connections drawn by hand.
  assert.match(plus, /<span class="boil sketch plus-sketch" data-boil="always"/);
  const done = await pageHead("plus/done");
  assert.match(done, /<meta name="robots" content="noindex, nofollow"/);
  // They are served only where accounts are on, so no page that is always served leads to one.
  for (const path of allPages) {
    if (path === "plus" || path === "plus/done") continue;
    const html = await pageHtml(path);
    assert.doesNotMatch(html, /href="\/plus\b/, path);
  }
  const headers = await readFile(new URL("_headers", root), "utf8");
  assert.match(headers, /^\/plus\/done\*\n {2}X-Robots-Tag: noindex, nofollow$/m);
});

test("the app needs no account; remote access needs a free one, made in the app", async () => {
  // The account pages are not built. Sign-in, sync and the account service were removed.
  for (const path of ["signin", "signup", "account", "verify-device"])
    await assert.rejects(access(new URL(`${path}/index.html`, root)), path);
  for (const path of ["", "download/", "privacy/", "terms/", "changelog/", "404/"]) {
    const html = await readFile(new URL(`${path}index.html`, root), "utf8");
    assert.doesNotMatch(html, /href="\/(?:signin|signup|account|verify-device)\b/, path);
    assert.doesNotMatch(html, /href="auracode:/, path);
    // The changelog is the project's history, so only its own chrome is held to the wording.
    const text = path === "changelog/" ? html.replace(/<main[\s\S]*<\/main>/, "") : html;
    assert.doesNotMatch(text, /Sign in|Sign up|Create (?:your |an )?account|[Ii]nvit/, path);
    assert.doesNotMatch(text, /open.source|Choose a plan|Subscribe now/i, path);
  }
  const home = await readFile(new URL("index.html", root), "utf8");
  assert.match(home, /free/);
  // The app itself needs no account; remote access needs a free Ghost account, made in the app
  // (docs/accounts.md). The page never says there is no account at all.
  assert.match(home, /The desktop app is free, MIT licensed, and needs no account\./);
  assert.match(home, /Remote access needs a free Ghost account, made in the app\./);
  assert.doesNotMatch(home, /There is no Ghost account|without an account/);
  // What will cost something is said before it does (owner, 1 December 2026): remote access is
  // free for now, and when and past how many connections that ends.
  assert.match(home, /Is remote access free\?/);
  assert.match(
    home,
    /From late January or early February 2027, more than 2 connections at once will need a paid plan\./,
  );
  const privacy = await readFile(new URL("privacy/index.html", root), "utf8");
  assert.match(privacy, /There is no Ghost account, no sign-in, and no payment/);
  assert.match(privacy, /BASH\.AI LLC/);
  const terms = await readFile(new URL("terms/index.html", root), "utf8");
  assert.match(terms, /Governing law and venue/);
  // No blank of the drafts is published.
  assert.doesNotMatch(
    terms + privacy,
    /\[(mailing address|phone number|effective date|DMCA agent)/,
  );
  // The line under each title gives the date the document itself gives: the Terms' line once
  // stayed a day behind its text.
  for (const [name, page] of [
    ["terms", terms],
    ["privacy", privacy],
  ]) {
    const stated = /<strong>Effective date:<\/strong> ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(page)?.[1];
    assert.ok(stated, `${name} states its effective date`);
    assert.ok(
      page.includes(`Effective <span data-legal-date="${name}">${stated}</span>.`),
      `${name}'s title line says ${stated}`,
    );
    // The markers the site's Worker puts an edited text and its date in place by: each once, the
    // text's holder last of its tag's attributes, and no div of its own inside it.
    assert.equal(page.split(` data-legal="${name}">`).length, 2, `${name} marks its text once`);
    assert.equal(
      page.split(` data-legal-date="${name}">`).length,
      2,
      `${name} marks its date once`,
    );
    const held = page.split(` data-legal="${name}">`)[1].split("</div>")[0];
    assert.doesNotMatch(held, /<div/, `${name}'s text holds no div`);
  }
});
test("third-party notices are emitted, shown in the site's frame and linked from every footer", async () => {
  const text = await readFile(new URL("third-party-notices.txt", root), "utf8");
  assert.match(text, /react-router/);
  assert.doesNotMatch(text, /SQLCipher|openssl-src/);
  const page = await readFile(new URL("third-party-notices/index.html", root), "utf8");
  // A page of the site's own, as Privacy and Terms are: its bar, its title, its foot.
  assert.match(page, /<body class="site">/);
  assert.match(page, /<h1 class="page-title">Third-party notices\.<\/h1>/);
  assert.match(page, /<footer/);
  // The notice text, word for word, in the markup.
  const shown = /<pre class="notices">([\s\S]*?)<\/pre>/.exec(page)?.[1];
  const decode = (html) =>
    html
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&quot;", '"')
      .replaceAll("&#x27;", "'")
      .replaceAll("&amp;", "&");
  assert.equal(decode(shown ?? ""), text);
  const home = await readFile(new URL("index.html", root), "utf8");
  assert.match(home, /<a href="\/third-party-notices">Notices<\/a>/);
  const headers = await readFile(new URL("_headers", root), "utf8");
  assert.match(
    headers,
    /\/third-party-notices\*\n {2}Content-Security-Policy: frame-ancestors 'none'/,
  );
});

test("the remote page is a tool of its own, never cached, framed or indexed", async () => {
  const html = await readFile(new URL("remote/index.html", root), "utf8");
  // It fills the screen: no site header or footer around it.
  assert.doesNotMatch(html, /class="site-nav"|<footer/);
  assert.match(html, /<main id="main" class="remote">/);
  // Without JavaScript nothing can be opened or sealed, and the page says so.
  assert.match(html, /<noscript><p>This page needs JavaScript/);
  assert.match(html, /<meta name="robots" content="noindex"\/>/);
  assert.match(html, /<meta name="referrer" content="no-referrer"\/>/);
  const headers = await readFile(new URL("_headers", root), "utf8");
  assert.match(
    headers,
    /\n\/remote\*\n {2}Cache-Control: no-store\n {2}X-Robots-Tag: noindex, nofollow\n/,
  );
  assert.match(headers, /\n\/remote\*\n {2}Content-Security-Policy: frame-ancestors 'none'\n/);
  // The page talks to the relay on this site and nowhere else.
  const connect = /connect-src ([^;]*);/.exec(headers)?.[1];
  assert.equal(
    connect,
    "'self' wss://onghost.dev wss://preview.onghost.dev wss://o7.codes wss://auracode.si",
  );
});

test("a page that is not there says so, on the site's own page", async () => {
  const html = await readFile(new URL("404/index.html", root), "utf8");
  assert.match(html, /<title>Page not found · Ghost<\/title>/);
  assert.match(html, /<meta name="robots" content="noindex"\/>/);
  assert.match(
    html,
    /<h1 class="title">This page does not exist\.(?:<!-- -->)? <span class="title-line">It may have moved\.<\/span><\/h1>/,
  );
  assert.match(
    html,
    /<div class="error-illustration"><svg class="sheet break"[^>]*>.*?<svg class="wing"/s,
  );
  assert.match(html, /<a class="btn btn-primary btn-lg" href="\/">Go home<\/a>/);
  assert.match(html, /<a class="btn btn-quiet btn-lg" href="\/download">Download Ghost<\/a>/);
  // The site's bar and foot are round it, as on any page.
  assert.match(html, /<header class="site-nav">/);
  assert.match(html, /<footer/);
  // It is never indexed or framed; the Worker serves it with status 404 (apps/web-worker).
  const headers = await readFile(new URL("_headers", root), "utf8");
  assert.match(headers, /\n\/404\*\n {2}X-Robots-Tag: noindex\n/);
  assert.match(headers, /\n\/404\*\n {2}Content-Security-Policy: frame-ancestors 'none'\n/);
});

test("link previews show the app, and each page gives its own title, line and address", async () => {
  // The card: the opening in miniature, a 1200x630 JPEG (scripts/product-images.mjs).
  const card = await readFile(new URL("og.jpg", root));
  assert.deepEqual(jpegSize(card), { width: 1200, height: 630 });
  for (const path of indexable) {
    const head = await pageHead(path);
    const address = `${site}/${path}`;
    const one = (pattern) => {
      const matches = [...head.matchAll(pattern)];
      assert.equal(matches.length, 1, `${address} should have one ${pattern}`);
      return matches[0][1];
    };
    const meta = (key) => {
      const attr = key.startsWith("og:") ? "property" : "name";
      return one(new RegExp(`<meta ${attr}="${key}" content="([^"]+)"/>`, "g"));
    };
    const title = one(/<title>([^<]+)<\/title>/g);
    const description = meta("description");
    assert.equal(one(/<link rel="canonical" href="([^"]+)"\/>/g), address);
    assert.equal(meta("og:url"), address);
    assert.equal(meta("og:site_name"), "Ghost ADE");
    assert.equal(meta("og:type"), "website");
    assert.equal(meta("og:locale"), "en_US");
    assert.equal(meta("og:image:width"), "1200");
    assert.equal(meta("og:image:height"), "630");
    assert.equal(meta("twitter:card"), "summary_large_image");
    assert.equal(meta("twitter:image:alt"), meta("og:image:alt"));
    for (const prefix of ["og", "twitter"]) {
      assert.equal(meta(`${prefix}:title`), title);
      assert.equal(meta(`${prefix}:description`), description);
      assert.equal(meta(`${prefix}:image`), `${site}/og.jpg`);
    }
  }
});

test("the site manifest and raster icons point to the generated wing at each size", async () => {
  const head = await pageHead("");
  assert.ok(head.includes('<link rel="manifest" href="/manifest.json"/>'));
  assert.ok(
    head.includes('<link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png"/>'),
  );
  const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
  assert.equal(manifest.name, "Ghost ADE");
  assert.equal(manifest.short_name, "Ghost");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.deepEqual(manifest.icons, [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
  ]);
  for (const { src, sizes } of [...manifest.icons, { src: "/favicon-48.png", sizes: "48x48" }]) {
    const png = await readFile(new URL(src.slice(1), root));
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a", src);
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
  }
});

test("the home page describes the site and desktop app in JSON-LD", async () => {
  const head = await pageHead("");
  const blocks = [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(blocks.length, 1);
  const json = blocks[0][1];
  assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
  assert.deepEqual(JSON.parse(json), {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Ghost ADE",
    url: `${site}/`,
    inLanguage: "en",
    publisher: {
      "@type": "Organization",
      "@id": `${site}/#publisher`,
      name: "BASH.AI LLC",
      url: `${site}/`,
      logo: `${site}/icon-512.png`,
    },
    mainEntity: {
      "@type": "SoftwareApplication",
      name: "Ghost ADE",
      alternateName: "Ghost",
      applicationCategory: "DeveloperApplication",
      publisher: { "@id": `${site}/#publisher` },
      downloadUrl: `${site}/download`,
      ...(release ? { softwareVersion: release.version } : {}),
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      url: `${site}/`,
      description: /<meta name="description" content="([^"]+)"/.exec(head)[1],
      image: `${site}/og.jpg`,
      operatingSystem: ["Windows", "macOS", "Linux"],
      isAccessibleForFree: true,
      license: "https://github.com/itscool2b/ghostADE/blob/main/LICENSE",
    },
  });
});

test("the sitemap lists only indexable pages served everywhere", async () => {
  // A new prerendered page needs an explicit decision about indexing.
  const pages = (await readdir(root, { recursive: true })).filter((file) =>
    file.endsWith("index.html"),
  );
  assert.deepEqual(pages.sort(), allPages.map((path) => join(path, "index.html")).sort());
  const robots = await readFile(new URL("robots.txt", root), "utf8");
  assert.equal(robots, "User-agent: *\nAllow: /\n\nSitemap: https://onghost.dev/sitemap.xml\n");
  const sitemap = await readFile(new URL("sitemap.xml", root), "utf8");
  const listed = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((match) => match[1]);
  assert.deepEqual(
    listed,
    sitemapPaths.map((path) => `${site}/${path}`),
  );
  const headers = await readFile(new URL("_headers", root), "utf8");
  const blocked = headers
    .split("\n\n")
    .filter((rule) => rule.includes("X-Robots-Tag: noindex"))
    .map((rule) => rule.split("\n")[0]);
  assert.deepEqual(blocked.sort(), ["/404*", "/admin*", "/plus/done*", "/remote*"]);
  for (const path of indexable) {
    const head = await pageHead(path);
    assert.doesNotMatch(head, /<meta name="robots"/, path);
    if (path) assert.doesNotMatch(head, /application\/ld\+json/, path);
  }
  for (const path of noindex) {
    const head = await pageHead(path);
    assert.match(head, /<meta name="robots" content="noindex(?:, nofollow)?"\/>/, path);
    assert.doesNotMatch(head, /rel="canonical"|application\/ld\+json/, path);
  }
});

/** A WebP's width and height, from its header (VP8, VP8L or VP8X). */
function webpSize(bytes) {
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");
  const kind = bytes.toString("ascii", 12, 16);
  if (kind === "VP8X")
    return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (kind === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  assert.equal(kind, "VP8 ");
  return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
}

/** A JPEG's width and height, from its first frame header. */
function jpegSize(bytes) {
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  for (let at = 2; at < bytes.length; ) {
    const marker = bytes.readUInt16BE(at);
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker))
      return { width: bytes.readUInt16BE(at + 7), height: bytes.readUInt16BE(at + 5) };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error("no frame header");
}
