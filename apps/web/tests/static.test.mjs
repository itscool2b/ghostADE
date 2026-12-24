import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { baseTokens, drawnApp, drawnAppCss } from "../../../packages/ui/scripts/drawn-app.mts";
import {
  LOGO_PATH,
  LOGO_SMALL_PATH,
  LOGO_VIEWBOX,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { BASE_THEME_NAME, THEME_IDS, THEMES } from "../../../packages/ui/src/graphite/themes.ts";
import { counted } from "../app/counted.ts";
import { CHAPTERS } from "../app/home/film-story.ts";
import { advance, leap, newRun } from "../app/home/rooftop-game.ts";
import { COINS, LENGTH, SHOWN } from "../app/home/rooftop-run.ts";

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

test("Rooftop's own run reaches the flag with every coin and every demon beaten", () => {
  // The page says how long the run is and marks its jumps before the game is loaded, and the game
  // plays the same steps when nobody has played yet.
  const run = newRun();
  while (!run.end && run.at < LENGTH * 2) {
    if (SHOWN.includes(run.at)) leap(run);
    advance(run);
  }
  assert.equal(run.end, "finished");
  assert.equal(run.at, LENGTH);
  assert.equal(run.coins.size, COINS);
  assert.equal(run.beaten.size, 3);
  assert.deepEqual(run.jumps, SHOWN, "it was on the ground for each of its jumps");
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
  const bytes = await Promise.all(files.map(async (path) => (await stat(join(folder, path))).size));
  const total = bytes.reduce((sum, size) => sum + size, 0);
  assert.ok(total <= 16 * 1024 * 1024, `${total} bytes`);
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
test("public pages are prerendered white, whole without JavaScript", async () => {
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
    // The site is always white: pinned on the root, so the shared tokens never turn dark, and the
    // browser is told the page has one scheme.
    assert.match(html, /<html[^>]*data-theme="light"/, path);
    assert.match(html, /<meta name="color-scheme" content="light"/, path);
    assert.match(html, /<meta name="theme-color" content="#ffffff"/, path);
    assert.doesNotMatch(html, /prefers-color-scheme/, path);
    assert.match(html, /<main/);
    assert.match(html, /<h1/);
  }
  // The remote page wears the paired computer's own theme, so nothing is pinned there.
  const remote = await readFile(new URL("remote/index.html", root), "utf8");
  assert.doesNotMatch(remote, /<html[^>]*data-theme=/);
  assert.match(remote, /<meta name="color-scheme" content="light dark"/);
  // Its browser bar is Ghost's own window colour in either appearance until a computer is paired.
  const tokens = await readFile(
    new URL("../../../packages/ui/src/graphite/tokens.css", import.meta.url),
    "utf8",
  );
  const { light, dark } = baseTokens(tokens);
  assert.deepEqual(
    Array.from(
      remote.matchAll(/<meta name="theme-color" media="([^"]+)" content="([^"]+)"/g),
      ([, media, colour]) => [media, colour],
    ),
    [
      ["(prefers-color-scheme: light)", light.window],
      ["(prefers-color-scheme: dark)", dark.window],
    ],
  );
  const downloads = await readFile(new URL("download/index.html", root), "utf8");
  // A card for each system, and the ghost has a place on every one of them.
  assert.deepEqual(
    [...downloads.matchAll(/<section id="([a-z]+)" class="installer-group"/g)].map((m) => m[1]),
    ["windows", "macos", "linux"],
  );
  assert.equal((downloads.match(/class="perch installer-ghost"/g) ?? []).length, 3);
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
  if (release?.version === "0.29.2")
    assert.match(home, /href="\/changelog#change-304">Model list updates<\/a>/);
  // The opening is type and the app drawn in the page itself. Every picture waits until it is near.
  // The film (home/Film.tsx) is the picture each of its chapters ends on until a script plays it.
  assert.doesNotMatch(home, /<canvas|<video|<iframe/);
  const pictures = [...home.matchAll(/<img ([^>]*)>/g)].map((match) => match[1]);
  const named = pictures.map((picture) => /src="([^"]+)"/.exec(picture)?.[1]);
  const agents = [
    "claude-code",
    "codex",
    "cursor",
    "grok",
    "opencode",
    "antigravity",
    "pi",
    "oh-my-pi",
    "hermes",
    "generic",
  ];
  const views = [
    "window",
    "browser",
    "terminal",
    "changes",
    "project",
    "environment",
    "dashboard",
    "appearance",
  ];
  assert.deepEqual(named, [
    ...agents.flatMap((agent) =>
      ["changes", "terminal", "chat"].map((view) => `/product/agents/${agent}-${view}.webp`),
    ),
    ...views.map((view) => `/product/film/still-${view}-2.webp`),
    "/art/rooftop.png",
  ]);
  for (const [i, picture] of pictures.entries()) {
    assert.match(picture, /width="\d+" height="\d+"/, named[i]);
    assert.match(picture, /loading="lazy"/, named[i]);
    // The front one of an agent's three and each of the film's eight say what they show. The two
    // behind it and the game's still repeat what is beside them.
    const says = /-chat\.webp$|\/film\/still-/.test(named[i]);
    assert.match(picture, says ? /alt="[^"]{30,}"/ : /alt=""/, named[i]);
  }
  /** What a piece of the page says, without its markup. */
  const words = (html) =>
    html
      .replace(/<svg[\s\S]*?<\/svg>/g, "")
      .replace(/<br\/>/g, " ")
      .replace(/<!-- -->/g, "")
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim();
  /** The values of the radios of one name, in the page's order. */
  const radios = (name) =>
    [...home.matchAll(/<input[^>]*type="radio"[^>]*>/g)]
      .map((match) => match[0])
      .filter((input) => input.includes(` name="${name}"`))
      .map((input) => /value="([^"]*)"/.exec(input)?.[1]);
  // Whoever can take the chat's next turn.
  assert.deepEqual(radios("next"), ["claude-code", "codex", "cursor", "opencode", "pi"]);
  assert.deepEqual(radios("agent"), agents);
  assert.deepEqual(radios("workspace"), views);
  assert.deepEqual(
    CHAPTERS.map(({ name }) => name),
    views,
  );
  assert.deepEqual(radios("theme"), [...THEME_IDS], "the wall has the desktop's themes, in order");
  assert.deepEqual(
    [...home.matchAll(/<label class="theme"[^>]*>([\s\S]*?)<\/label>/g)].map(([, tile]) =>
      words(tile),
    ),
    [BASE_THEME_NAME, ...THEMES.map(({ name }) => name)],
  );
  assert.deepEqual(radios("frame"), ["0", "1", "2", "3"]);
  // One of each is chosen before a script runs.
  assert.equal((home.match(/<input[^>]*type="radio"[^>]*checked=""/g) ?? []).length, 5);
  for (const label of ["Agents Ghost runs", "Explore the workspace", "Themes"])
    assert.match(home, new RegExp(`role="radiogroup" aria-label="${label}"`));
  assert.match(home, /turn it on in Settings under Experiments/);
  assert.match(home, /Ghost for iPhone/);
  assert.match(home, /Ghost, Void, Bone, Obsidian, Moss and Orchid/);
  assert.match(home, /any agent that speaks ACP/);
  assert.equal(
    words(/<h1 id="hero-title"[^>]*>([\s\S]*?)<\/h1>/.exec(home)?.[1]),
    "Many agents. One window.",
  );
  // Every place a link leads to: the header's, the footer's, and those that were given out before.
  const places = [
    "agents",
    "all-agents",
    "switching",
    "handoff",
    "factory",
    "routes",
    "report",
    "remote",
    "pairing",
    "features",
    "worktrees",
    "memory",
    "secrets",
    "queue",
    "tasks",
    "phone",
    "tui",
    "dictation",
    "aloud",
    "canvas",
    "colorways",
    "themes",
    "trust",
    "games",
    "shipped",
    "faq",
    "download",
  ];
  for (const place of places)
    assert.equal(home.split(` id="${place}"`).length, 2, `#${place} is there once`);
  for (const [, place] of home.matchAll(/href="\/#([^"]+)"/g))
    assert.ok(places.includes(place), `#${place}`);
  const archive = await readFile(new URL("changelog/index.html", root), "utf8");
  const links = [...home.matchAll(/href="\/changelog#(change-\d+)"/g)];
  assert.equal(links.length, (home.match(/<li class="release"/g) ?? []).length);
  assert.ok(links.length >= 3, `${links.length} releases`);
  for (const [, id] of links) assert.ok(archive.includes(`id="${id}"`), id);
  // Three stories with a stage and their cards, three cards in the dark part, three stages of games.
  assert.equal((home.match(/<section class="story wrap"/g) ?? []).length, 3);
  assert.equal((home.match(/<article class="story-card"/g) ?? []).length, 7);
  assert.equal((home.match(/<article class="night-card"/g) ?? []).length, 3);
  assert.equal((home.match(/<article class="games-stage"/g) ?? []).length, 3);
  // What is drawn as the app is said in words, and the drawing itself is kept from a reader.
  const scenes = [...home.matchAll(/<div class="ui scene [^"]*">(<[^>]*>)/g)];
  assert.ok(scenes.length >= 10, `${scenes.length} scenes`);
  for (const [scene, first] of scenes) assert.equal(first, '<p class="sr-only">', scene);
  assert.match(home, /Bring your own subscription: (?:<!-- -->)?Claude, ChatGPT, Cursor,/);
  assert.match(home, /Can I use my own subscription\?/);
  assert.match(home, /<section class="wrap faq" id="faq"/);
  assert.equal((home.match(/<div class="faq-group"/g) ?? []).length, 3);
  assert.equal((home.match(/<details class="faq-item"/g) ?? []).length, 10);
  // Every installer, behind the one fold of the last part.
  assert.equal((home.match(/<details class="expand"/g) ?? []).length, 1);
  if (release)
    for (const download of release.downloads)
      assert.ok(home.includes(`href="${counted(download.url)}"`), download.file);
  // No label stands over a heading (no eyebrows): from the start of each part to its heading there
  // is only markup.
  const headings = [...home.matchAll(/<h2 /g)].map((match) => match.index);
  assert.equal(headings.length, 11, "one for each part but the opening and the one sentence");
  for (const at of headings) {
    const start = Math.max(home.lastIndexOf("<section", at), home.lastIndexOf("<article", at));
    assert.equal(words(home.slice(start, at)), "", home.slice(at, at + 60));
  }
  // Headings are in one ink: a second sentence is a line of its own, never a second colour.
  assert.doesNotMatch(home, /class="[^"]*\btone\b/);
  assert.match(home, /Bring your agents together\.|>Bring<\/span>/);
});
test("the app drawn on the page wears the desktop's own colors, in every theme", async () => {
  const read = async (file) =>
    (await readFile(new URL(file, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  const base = await read("../app/styles/base.css");
  const tokens = await read("../../../packages/ui/src/graphite/tokens.css");
  const { light } = baseTokens(tokens);
  /** The first value base.css gives a name, on one line. */
  const ours = (name) =>
    new RegExp(`^\\s*${name}:\\s*([^;]+);`, "m").exec(base)?.[1].replace(/\s+/g, " ");
  // Ghost light, which it wears unless a drawing says otherwise.
  for (const [name, value] of Object.entries(drawnApp(light, "light")))
    assert.equal(ours(`--m-${name}`), value, `--m-${name}`);
  // Every other theme and the dark are written by the script that writes the desktop's.
  assert.equal(await read("../app/styles/theme-colors.css"), drawnAppCss(tokens));
  // The page itself is the same white, ink and blue.
  for (const [name, token] of Object.entries({
    "--s-bg": "glass-layer",
    "--s-ink": "fg-1",
    "--s-soft": "fg-2",
    "--s-faint": "fg-3",
    "--s-line": "line",
    "--s-ghost": "ghost",
    "--s-blue": "volt",
    "--s-mark": "accent-line",
    "--s-chosen": "chosen",
    "--s-focus": "focus",
    "--s-green": "green",
    "--s-red": "red",
  }))
    assert.equal(ours(name), light[token], `${name} is the desktop's --g-${token}`);
  assert.equal(ours("--s-bg"), "#ffffff");
});
test("every ghost in the HTML is the logo, whole, on every page", async () => {
  const box = `viewBox="0 0 ${LOGO_VIEWBOX[0]} ${LOGO_VIEWBOX[1]}"`;
  for (const path of indexable.concat("plus/done", "404")) {
    const html = await pageHtml(path);
    const drawn = [...html.matchAll(/<svg class="(?:g-ghost|g-logo)[^"]*"[^>]*>.*?<\/svg>/gs)].map(
      (match) => match[0],
    );
    // The bar's and the footer's at least. A script moves them from there, and only there.
    assert.ok(drawn.length >= 2, `/${path}: ${drawn.length} ghosts`);
    for (const ghost of drawn) {
      assert.ok(ghost.includes(box), `/${path}: ${ghost.slice(0, 120)}`);
      const outline = / d="([^"]+)"/.exec(ghost)?.[1];
      assert.ok(
        [LOGO_PATH, LOGO_SMALL_PATH].includes(outline),
        `/${path}: ${outline?.slice(0, 60)}`,
      );
    }
    // What the ghost replaced (owner, 23 December 2026) is nowhere beside it.
    assert.doesNotMatch(html, /class="[^"]*\bwing\b|class="boil/, `/${path}`);
  }
});
test("each release on the home page carries the day CHANGELOG.md files it under", async () => {
  const home = await pageHtml("");
  const source = await readFile(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
  const filed = new Map();
  for (const day of source.split(/^## /m).slice(1))
    for (const [, pull] of day.matchAll(/\(\[#(\d+)\]\(https:/g)) filed.set(pull, day.slice(0, 10));
  const shown = home.split(/<li class="release"/).slice(1);
  assert.ok(shown.length >= 3);
  for (const release of shown) {
    const pull = /href="\/changelog#change-(\d+)"/.exec(release)?.[1];
    assert.equal(/<time dateTime="([\d-]+)"/i.exec(release)?.[1], filed.get(pull), `#${pull}`);
  }
});
test("every picture of the app is in the build, dot for dot as the app draws it", async () => {
  // Owner, 23 December 2026: every picture of the app is of the highest quality. So each is as many
  // whole pixels to a point of the window as it says, and is stored without losing any (webpSize).
  const reel = JSON.parse(await readFile(new URL("../app/film.json", import.meta.url), "utf8"));
  const home = await pageHtml("");
  const pictures = [...home.matchAll(/<img ([^>]*src="\/product\/[^>]*)>/g)].map(
    (match) => match[1],
  );
  const wanted = new Map();
  for (const picture of pictures.filter((each) => each.includes("/agents/"))) {
    assert.match(picture, / width="900" height="640"/);
    wanted.set(/\/product\/([^"]+)"/.exec(picture)[1], { width: 1800, height: 1280 });
  }
  assert.equal(wanted.size, 30, "three of each agent");
  assert.deepEqual(reel.densities, [2, 3]);
  for (const density of reel.densities)
    for (const [part, { box }] of Object.entries(reel.parts))
      wanted.set(`film/${part}-${density}.webp`, {
        width: box[2] * density,
        height: box[3] * density,
      });
  // Nothing is there that nothing shows.
  const folder = new URL("product/", root);
  const files = (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(fileURLToPath(folder), join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    );
  assert.deepEqual(files.sort(), [...wanted.keys()].sort());
  for (const [file, size] of wanted)
    assert.deepEqual(webpSize(await readFile(new URL(file, folder))), size, file);
  // The film tells its story with every one of its parts, and each chapter ends on its still.
  const told = CHAPTERS.flatMap(({ name, base, moments }) => [
    `still-${name}`,
    ...base,
    ...moments.flatMap(({ show = [] }) => show.map((part) => [part].flat()[0])),
  ]);
  assert.deepEqual([...new Set(told)].sort(), Object.keys(reel.parts).sort());
  // A still is offered at both, for the browser to take what its screen can show.
  for (const { name } of CHAPTERS) {
    const still = pictures.find((picture) => picture.includes(`/film/still-${name}-`));
    assert.match(still, / width="1440" height="900"/, name);
    for (const density of reel.densities)
      assert.ok(
        still.includes(`/product/film/still-${name}-${density}.webp ${reel.width * density}w`),
        `${name} at ${density}`,
      );
  }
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
  assert.match(plus, /Connections at once<\/th><td data-plan="free">2<\/td><td>25<\/td>/);
  assert.match(
    lead,
    /Remote access is free for now\. From late January or early February 2027, more than 2 connections at once will need a paid plan\./,
  );
  assert.ok(plus.includes(`<meta name="description" content="${lead}"/>`));
  assert.match(plus, /free Ghost account gives you 25 connections at once/);
  assert.match(plus, /\$5/);
  assert.match(plus, /\$48 a year/);
  // Beside its title, a ghost for each of the plan's connections.
  assert.equal((plus.match(/<svg class="place"/g) ?? []).length, 25);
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
  assert.match(html, /<div class="error-ghost"><svg class="g-ghost"/);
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
  // The card: the opening in miniature, 1200x630 points at two pixels to each, as a JPEG
  // (scripts/product-images.mjs).
  const card = await readFile(new URL("og.jpg", root));
  assert.deepEqual(jpegSize(card), { width: 2400, height: 1260 });
  assert.ok(card.length < 600_000, `${card.length} bytes`);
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
    assert.equal(meta("og:image:width"), "2400");
    assert.equal(meta("og:image:height"), "1260");
    assert.equal(meta("twitter:card"), "summary_large_image");
    assert.equal(meta("twitter:image:alt"), meta("og:image:alt"));
    for (const prefix of ["og", "twitter"]) {
      assert.equal(meta(`${prefix}:title`), title);
      assert.equal(meta(`${prefix}:description`), description);
      assert.equal(meta(`${prefix}:image`), `${site}/og.jpg`);
    }
  }
});

test("the site manifest and raster icons point to the generated ghost at each size", async () => {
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
  // The splash a phone shows while the page opens is as white as the page.
  assert.equal(manifest.background_color, "#ffffff");
  assert.equal(manifest.theme_color, "#ffffff");
  assert.deepEqual(manifest.icons, [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    {
      src: "/icon-maskable-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    },
  ]);
  for (const { src, sizes } of [...manifest.icons, { src: "/favicon-48.png", sizes: "48x48" }]) {
    const png = await readFile(new URL(src.slice(1), root));
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a", src);
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes, src);
    // The sheet's icon: the ghost's own blue on its near black tile.
    const palette = png.subarray(png.indexOf("PLTE") + 4).toString("hex", 0, 32 * 3);
    assert.ok(palette.startsWith("080808"), `${src} stands on another tile`);
    assert.ok(palette.endsWith("8cc3ff"), `${src} is drawn in another blue`);
  }
  assert.match(await readFile(new URL("favicon.svg", root), "utf8"), /#080808.*#8cc3ff/s);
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

/** A lossless WebP's width and height, from its header. A picture that lost anything is refused. */
function webpSize(bytes) {
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.toString("ascii", 8, 16), "WEBPVP8L");
  const bits = bytes.readUInt32LE(21);
  return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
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
