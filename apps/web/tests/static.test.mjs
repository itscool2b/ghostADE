import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readdir, readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { runInNewContext } from "node:vm";
import { baseTokens, drawnApp } from "../../../packages/ui/scripts/drawn-app.mts";
import { pixels } from "../../../packages/ui/scripts/icon.mts";
import {
  LOGO_CAP,
  LOGO_COLOR,
  LOGO_TILE,
  LOGO_UNDER,
  LOGO_VIEWBOX,
  logoParts,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { counted } from "../app/counted.ts";
import { directoryId, GROUPS } from "../app/feature-catalog.ts";
import { FEATURE_NAMES } from "../app/feature-names.ts";
import { CHAPTERS } from "../app/home/film-story.ts";
import { FORMER_HOSTS, onApple } from "../app/remote/home.ts";
import { FREE_FOR_NOW } from "../app/remote-access.ts";

const root = new URL("../build/client/", import.meta.url);
const site = "https://onghost.dev";
const sitemapPaths = [
  "",
  "features",
  "bots",
  "compare",
  "from/conductor",
  "download",
  "changelog",
  "privacy",
  "terms",
  "third-party-notices",
];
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
  const served =
    /\.(?:js|css|json|webmanifest|txt|md|xml|svg|png|jpe?g|webp|ico|woff2?)$|(?:^|\/)index\.html$|^install\.sh$/;
  assert.doesNotMatch("other/install.sh", served);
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

test("prerendered pages follow the device appearance without JavaScript", async () => {
  // The browser bar uses Ghost's window colours. Remote can adopt a paired computer's look later.
  const tokens = await readFile(
    new URL("../../../packages/ui/src/graphite/tokens.css", import.meta.url),
    "utf8",
  );
  const { light, dark } = baseTokens(tokens);
  for (const path of allPages) {
    const html = await pageHtml(path);
    assert.doesNotMatch(html, /<html[^>]*data-theme=/, path);
    assert.match(html, /<meta name="color-scheme" content="light dark"/, path);
    const bars = html.match(/<meta name="theme-color"[^>]*>/g) ?? [];
    assert.deepEqual(
      bars.map((tag) => [/media="([^"]+)"/.exec(tag)?.[1], /content="([^"]+)"/.exec(tag)?.[1]]),
      [
        ["(prefers-color-scheme: light)", light.window],
        ["(prefers-color-scheme: dark)", dark.window],
      ],
      path,
    );
    if (path === "remote" || path === "admin") continue;
    assert.match(html, /<main/, path);
    assert.match(html, /<h1/, path);
  }
});
test("the download page offers each system's installers, and says how they are signed", async () => {
  const downloads = await pageHtml("download");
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
    const servers = release.downloads.filter((item) => item.kind.endsWith("_server"));
    assert.equal(release.downloads.length - servers.length, 6);
    if (servers.length) {
      assert.deepEqual(servers.map((item) => item.kind).sort(), [
        "linux_arm64_server",
        "linux_x64_server",
      ]);
      assert.ok(downloads.includes('href="/install.sh"'));
    }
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
});

/* ---------------------------------------------------------------------------- the home page */

/** What a piece of the page says, without its markup. */
const words = (html) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, "")
    .replace(/<br\/>/g, " ")
    .replace(/<!-- -->/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** How often something is in it. */
const count = (html, what) => html.split(what).length - 1;
/** The radios of one name: their values in the page's order, and the one chosen before a script runs. */
function radios(home, name) {
  const inputs = [...home.matchAll(/<input[^>]*type="radio"[^>]*>/g)]
    .map((match) => match[0])
    .filter((input) => input.includes(` name="${name}"`));
  const value = (input) => /value="([^"]*)"/.exec(input)?.[1];
  const chosen = inputs.filter((input) => input.includes(' checked=""'));
  assert.equal(chosen.length, 1, `one ${name} is chosen`);
  return { values: inputs.map(value), chosen: value(chosen[0]) };
}
const pictures = (home) => [...home.matchAll(/<img ([^>]*)>/g)].map((match) => match[1]);
const source = (picture) => /src="([^"]+)"/.exec(picture)?.[1];

const AGENTS = [
  "claude-code",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "pi",
  "oh-my-pi",
  "hermes",
];

test("the home page opens with one statement, and each part with its heading", async () => {
  const home = await pageHtml("");
  assert.equal(
    words(/<h1 id="hero-title"[^>]*>([\s\S]*?)<\/h1>/.exec(home)?.[1]),
    "Ecosystem for all your agents",
  );
  assert.match(home, /<title>Ghost ADE · Ecosystem for all your agents<\/title>/);
  const actions = /<div class="hero-actions">([\s\S]*?)<\/div>/.exec(home)?.[1] ?? "";
  assert.deepEqual(
    [...actions.matchAll(/href="([^"]+)"/g)].map(([, href]) => href),
    ["/#download", "/#tour"],
  );
  assert.match(home, /class="hero-news" href="\/#changelog"/);
  const brands = [
    ...home.matchAll(/<a (?=[^>]*href="\/#agents")[^>]*class="hero-agent" data-brand="([^"]+)"/g),
  ];
  assert.deepEqual(
    brands.map(([, id]) => id),
    AGENTS.slice(0, 6),
  );
  for (const [, id] of brands) assert.equal(count(home, `id="pick-${id}"`), 1);
  assert.match(home, /class="[^"]*\bhero-ghost\b/);
  assert.deepEqual(
    [...home.matchAll(/<section [^>]*id="([^"]+)"[^>]*aria-labelledby="([^"]+)"/g)].map(
      ([, id, title]) => [id, title],
    ),
    [
      ["top", "hero-title"],
      ["subscriptions", "plans-title"],
      ["agents", "agents-title"],
      ["factory", "factory-title"],
      ["remote", "remote-title"],
      ["tour", "tour-title"],
      ["features", "features-title"],
      ["faq", "faq-title"],
      ["changelog", "updates-title"],
      ["download", "close-title"],
    ],
  );
  // No label stands over a heading (no eyebrows): from the start of each part to its heading there
  // is only markup.
  const headings = [...home.matchAll(/<h2 [^>]*class="title"/g)].map((match) => match.index);
  assert.equal(headings.length, 9, "one for each part after the opening");
  for (const at of headings) {
    const start = Math.max(home.lastIndexOf("<section", at), home.lastIndexOf("<article", at));
    assert.equal(words(home.slice(start, at)), "", home.slice(at, at + 60));
  }
  // Headings are in one ink: a second sentence is a line of its own, never a second colour.
  assert.doesNotMatch(home, /class="[^"]*\btone\b/);
  // What was taken out stays out (owner, 23 and 24 December 2026).
  assert.doesNotMatch(home, /<canvas|<video|<iframe|class="release"|name="theme"|Rooftop/);
});

test("every place of the home page that was ever linked is there once", async () => {
  const home = await pageHtml("");
  const places = [
    "subscriptions",
    "tour",
    "changelog",
    "installers",
    "before-you-install",
    "release-notes",
    "sections",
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
    "coordination",
    "handoffs",
    "annotate",
    "diffs",
    "worktrees",
    "memory",
    "secrets",
    "queue",
    "tasks",
    "phone",
    "games",
    "tui",
    "dictation",
    "aloud",
    "canvas",
    "colorways",
    "trust",
    "faq",
    "download",
  ];
  for (const place of places) assert.equal(count(home, ` id="${place}"`), 1, `#${place}`);
  // Every page's bar and foot lead only to those.
  for (const path of allPages)
    for (const [, place] of (await pageHtml(path)).matchAll(/href="\/#([^"]+)"/g))
      assert.equal(count(home, ` id="${place}"`), 1, `/${path}: #${place}`);
});

test("each agent continues the same plan with a distinct, accessible handoff", async () => {
  const home = await pageHtml("");
  const section = /<section [^>]*id="agents"[^>]*>([\s\S]*?)<\/section>/.exec(home)?.[1] ?? "";
  const choices = [...section.matchAll(/<label class="agent-choice"[^>]*>([\s\S]*?)<\/label>/g)];
  const names = choices.map(([, label]) => words(label));
  assert.deepEqual(names, [
    "Claude Code",
    "Codex",
    "Cursor",
    "Grok Build",
    "OpenCode",
    "Antigravity",
    "Pi",
    "oh-my-pi",
    "Hermes",
  ]);
  assert.match(section, /role="radiogroup" aria-label="Agents Ghost runs"/);
  assert.deepEqual(radios(section, "agent"), { values: AGENTS, chosen: "claude-code" });
  assert.equal(count(section, 'class="name-mark"'), AGENTS.length);
  assert.equal(count(section, '<figure class="agent-preview"'), AGENTS.length);
  assert.doesNotMatch(section, /<picture|<img|\b(?:themes?|colou?rways?)\b/i);
  assert.doesNotMatch(home, /\/product\/agents\//);
  const answers = new Set();
  for (const [index, agent] of AGENTS.entries()) {
    const source = agent === "codex" ? "Claude Code" : "Codex";
    const recipient = names[index];
    const preview =
      new RegExp(`<figure class="agent-preview" id="agent-${agent}">([\\s\\S]*?)</figure>`).exec(
        section,
      )?.[1] ?? "";
    assert.ok(choices[index][1].includes(`aria-describedby="agent-${agent}"`), agent);
    const plan = /class="handoff-plan"[^>]*>([\s\S]*?)<\/div>/.exec(preview)?.[1] ?? "";
    assert.ok(words(plan).includes(`${source}’s plan`), agent);
    assert.match(plan, /Bind the shortcut/, agent);
    assert.ok(preview.includes(`class="handoff-chat" data-brand="${agent}"`), agent);
    const ask = /class="handoff-ask">([^<]+)<\/p>/.exec(preview)?.[1];
    const reply = /class="handoff-answer"><strong>([\s\S]*?)<\/strong><p>([^<]+)<\/p>/.exec(
      preview,
    );
    assert.ok(ask && reply, agent);
    assert.equal(words(reply[1]), recipient, agent);
    answers.add(reply[2]);
    assert.match(preview, /class="handoff-diff">[\s\S]*?<code>[^<]+<\/code>/, agent);
    const caption = /<figcaption[^>]*>([\s\S]*?)<\/figcaption>/.exec(preview)?.[1] ?? "";
    assert.equal(
      words(caption),
      `${recipient} picks up ${source}’s command menu plan. ${ask} ${reply[2]}`,
      agent,
    );
  }
  assert.equal(answers.size, AGENTS.length, "each selection has a different reply");
});

test("the stories say in words what their scenes draw", async () => {
  const home = await pageHtml("");
  // The parts told in chapters: each a radio with its title and a sentence, the first one chosen.
  for (const [part, names] of Object.entries({
    factory: ["goal", "routes", "report"],
    remote: ["answer", "pair", "assistant"],
  })) {
    assert.deepEqual(radios(home, `${part}-chapter`), { values: names, chosen: names[0] }, part);
    for (const name of names) {
      const title = new RegExp(`<h3><label for="${part}-${name}">([^<]+)</label></h3>`).exec(home);
      const text = new RegExp(`<p id="${part}-${name}-text">([^<]+)</p>`).exec(home);
      assert.ok(title?.[1].trim().length >= 5 && text?.[1].length > 40, `${part} ${name}`);
      assert.equal(count(home, `data-scene="${name}"`), 1, name);
    }
  }
  // A drawing itself is kept from a reader, who hears what it shows.
  const scenes = [...home.matchAll(/<div class="(?:routing|screen)"[^>]*>(<[^>]*>)/g)];
  assert.equal(scenes.length, 3 + 3, "the three routing diagrams and three phone screens");
  for (const [scene, first] of scenes) assert.equal(first, '<p class="sr-only">', scene);
  assert.match(home, /Enable Software Factory in Settings under Experiments/);
  assert.match(home, /on your iPhone or in a browser/);
  assert.equal(count(home, '<details class="r-static">'), 2, "both outcomes work without scripts");
  assert.match(home, /All shortcut tests passed/);
  assert.match(home, /Request rejected/);
});

test("every shortcut in the home page index leads to a complete feature description", async () => {
  const home = await pageHtml("");
  const features = await pageHtml("features");
  assert.equal(count(home, 'class="expand feature-group"'), 7);
  assert.deepEqual(
    [...home.matchAll(/class="feature-panel" [^>]*href="\/#([^"]+)"/g)].map(([, id]) => id),
    ["worktrees", "memory", "tasks"],
  );
  for (const art of ["trees-art", "memory-art", "tasks-art"])
    assert.equal(count(home, `class="${art}"`), 1, art);
  assert.equal(count(home, 'class="feature-diagram"'), 7);
  const rows = [...features.matchAll(/<li class="page-row" id="([^"]+)">([\s\S]*?)<\/li>/g)];
  const entries = GROUPS.flatMap(({ entries }) => entries);
  assert.deepEqual(
    rows.map(([, id]) => id),
    entries.map(({ id }) => id),
  );
  assert.ok(
    GROUPS.every(({ entries }) => entries.length > 0),
    "every group has features",
  );
  assert.ok(home.includes(`placeholder="Search ${entries.length} features"`));
  assert.deepEqual(
    [...home.matchAll(/class="feature-next text-link" [^>]*href="\/#([^"]+)"/g)].map(
      ([, id]) => id,
    ),
    [...GROUPS.slice(1).map(({ id }) => directoryId(id)), "subscriptions"],
  );
  assert.equal(count(features, 'class="feature-diagram"'), 7);
  const named = new Map();
  const links = new Map();
  for (const [, id, row] of rows) {
    const title = /<strong>([^<]+)<\/strong>/.exec(row)?.[1];
    assert.ok(title, id);
    assert.match(row, /<p>[^<]{30,}<\/p>/, id);
    assert.match(row, /<svg[^>]* aria-hidden="true"/, id);
    assert.ok(!named.has(id), id);
    named.set(id, title);
    const link = /<a class="feature-related text-link" href="\/features#([^"]+)">([^<]+)<svg/.exec(
      row,
    );
    assert.ok(link, `${id} has a named continuation`);
    assert.equal(count(row, "<a "), 1, id);
    const [, next, label] = link;
    links.set(id, next);
    assert.equal(
      label,
      next === "sign-ins" ? "Agent sign-ins" : entries.find((item) => item.id === next)?.title,
      id,
    );
    const target = directoryId(id);
    const inline = row.replace(`/features#${next}`, `/#${directoryId(next)}`);
    assert.ok(home.includes(`<li class="page-row" id="${target}">${inline}</li>`), target);
  }
  assert.equal(links.get("memory"), "handoffs");
  assert.equal(links.get("browser"), "annotate");
  assert.equal(links.get("device-control"), "phone");
  // A reader can follow the whole sequence without getting stuck between two recommendations.
  const visited = new Set();
  let next = "setup";
  while (!visited.has(next)) {
    assert.ok(links.has(next), `missing feature #${next}`);
    visited.add(next);
    next = links.get(next);
  }
  assert.equal(visited.size, entries.length);
  assert.equal(next, "setup");
  for (const [id, title] of Object.entries(FEATURE_NAMES)) {
    assert.ok(home.includes(`<li class="page-row" id="${id}">`), id);
    assert.equal(named.get(id), title, id);
  }
  // All the links to features, including the short cuts from other pages, have a single destination.
  for (const path of allPages)
    for (const [, id] of (await pageHtml(path)).matchAll(/href="\/features#([^"]+)"/g))
      assert.equal(count(features, ` id="${id}"`), 1, `/${path}: /features#${id}`);
  assert.ok(features.includes(FREE_FOR_NOW));
  assert.match(features, /Software Factory in Settings under Experiments/);
  assert.match(home, /class="film-frame"/);
  assert.deepEqual(radios(home, "workspace"), radios(features, "workspace"));
});

test("the features page offers the complete tour without JavaScript", async () => {
  const features = await pageHtml("features");
  const views = CHAPTERS.map(({ name }) => name);
  assert.deepEqual(views, [
    "window",
    "browser",
    "terminal",
    "changes",
    "project",
    "environment",
    "dashboard",
    "appearance",
  ]);
  assert.match(features, /role="radiogroup" aria-label="Explore the workspace"/);
  assert.deepEqual(radios(features, "workspace"), { values: views, chosen: "window" });
  for (const { name, title, copy } of CHAPTERS) {
    assert.equal(count(features, `aria-describedby="about-${name}"`), 1, name);
    const note = new RegExp(`<p class="film-note" id="about-${name}">([\\s\\S]*?)</p>`).exec(
      features,
    );
    assert.equal(words(note?.[1] ?? ""), `${title} ${copy}`, name);
  }
});

test("the home page answers fourteen questions and offers every installer", async () => {
  const home = await pageHtml("");
  assert.match(home, /<section class="wrap faq" id="faq"/);
  assert.equal(count(home, '<div class="faq-group"'), 3);
  assert.equal(home.match(/<details [^>]*class="faq-item"/g)?.length, 14);
  assert.match(home, /Can I use my own subscription\?/);
  assert.ok(home.includes(FREE_FOR_NOW));
  const privacy = home.split('<div class="faq-group" id="trust">')[1]?.split("</section>")[0] ?? "";
  assert.equal(count(privacy, 'class="faq-item"'), 3);
  assert.match(privacy, /Ghost stores its token in your operating system’s secure storage/);
  assert.match(privacy, /Full access skips approval/);
  assert.match(privacy, /Remote sessions use end-to-end encryption/);
  assert.match(privacy, /Agents still send requests to their own services/);
  assert.match(privacy, /href="\/privacy"/);
  assert.match(
    home,
    /Sign in through your agent to use an existing Claude, ChatGPT, Cursor, SuperGrok, Google AI or OpenCode Go plan/,
  );
  // Every installer, behind the one fold of the last part.
  assert.match(home, /id="close-title">Bring your agents to Ghost/);
  assert.match(home, /Free and open source for Windows, macOS and Linux\./);
  assert.equal(home.match(/<details [^>]*class="expand close-files"/g)?.length, 1);
  if (release)
    for (const download of release.downloads)
      assert.ok(home.includes(`href="${counted(download.url)}"`), download.file);
});

test("tour pictures load lazily with descriptions on both pages", async () => {
  const home = pictures(await pageHtml(""));
  const film = pictures(await pageHtml("features"));
  const marks = home.filter((picture) => picture.includes('class="g-agent-mark-logo"'));
  const inline = home.filter((picture) => source(picture)?.startsWith("/product/film/"));
  assert.deepEqual(inline.map(source), film.map(source));
  assert.deepEqual(
    film.map(source),
    CHAPTERS.map(({ name }) => `/product/film/still-${name}-2.webp`),
  );
  for (const picture of [...inline, ...film]) {
    assert.match(picture, /width="\d+" height="\d+"/, source(picture));
    assert.match(picture, /loading="lazy"/, source(picture));
    assert.match(picture, /alt="[^"]{30,}"/, source(picture));
  }
  // The rest are the assistants' own marks on the phone's glass, each beside its name.
  assert.equal(marks.length, 5, "the four of them, and the one that is talked to");
  for (const mark of marks) assert.match(mark, / alt="" width="\d+" height="\d+"/, source(mark));
});
const channels = (hex) =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(" ");
test("the app drawn on the page wears the desktop's own colors", async () => {
  const read = async (file) =>
    (await readFile(new URL(file, import.meta.url), "utf8")).replaceAll("\r\n", "\n");
  const base = await read("../app/styles/base.css");
  const tokens = await read("../../../packages/ui/src/graphite/tokens.css");
  const { light } = baseTokens(tokens);
  /** The first value base.css gives a name, on one line. */
  const ours = (name) =>
    new RegExp(`^\\s*${name}:\\s*([^;]+);`, "m").exec(base)?.[1].replace(/\s+/g, " ");
  for (const [name, value] of Object.entries(drawnApp(light)))
    assert.equal(ours(`--m-${name}`), value, `--m-${name}`);
  // The site has a neutral text palette and retains the desktop's blue accents.
  for (const [name, token] of Object.entries({
    "--s-bg": "glass-layer",
    "--s-ghost": "ghost",
    "--s-blue": "volt",
    "--s-mark": "accent-line",
    "--s-chosen": "chosen",
    "--s-focus": "focus",
    "--s-selection": "selection",
    "--s-green": "green",
  }))
    assert.equal(ours(name), light[token], `${name} is the desktop's --g-${token}`);
  assert.equal(ours("--s-bg"), "#ffffff");
  // The app's icon stands on white on either page, with the cap for a light ground.
  const icon = /\n\.how-tile,\n\.r-icon \{\n([^}]+)\}/.exec(base)?.[1];
  for (const line of [
    `--g-ghost-cap: ${LOGO_CAP.light}`,
    `--g-ghost-under: ${LOGO_UNDER.light}`,
    `background: ${LOGO_TILE}`,
  ])
    assert.ok(icon?.includes(`  ${line};\n`), line);
  for (const name of ["ink", "soft", "faint", "line"]) {
    const value = ours(`--s-${name}`);
    assert.match(value, /^#([a-f0-9]{2})\1\1$/i, name);
  }
  // On the dark page all of them are Ghost Dark's own tokens, and a token that was renamed is
  // missed here and not on the page. What is no colour of the light page has no dark one.
  const dark = /\n@media \(prefers-color-scheme: dark\) \{\n([\s\S]*?)\n\}\n/.exec(base)?.[1] ?? "";
  const named = [...dark.matchAll(/^\s*(--[sm]-[\w-]+):\s*([^;]+);/gm)];
  assert.ok(named.length > 40, `${named.length} colours of the dark page`);
  for (const [, name, value] of named) {
    assert.ok(ours(name), `${name} stands on the light page too`);
    for (const [, token] of value.matchAll(/var\(--g-([\w-]+)\)/g))
      assert.ok(baseTokens(tokens).dark[token], `${name}: there is no --g-${token}`);
  }
  const ink = baseTokens(tokens).dark["fg-1"];
  assert.ok(
    named.some(([, name, value]) => name === "--s-k" && value === channels(ink)),
    `--s-k is the ink of the dark page, ${channels(ink)}`,
  );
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
      const parts = [...ghost.matchAll(/ class="g-ghost-(\w+)" d="([^"]+)"/g)].map(
        ([, part, d]) => [part, d],
      );
      assert.ok(
        [false, true].some((small) => isDeepStrictEqual(parts, logoParts(small))),
        `/${path}: ${parts.map(([part, d]) => `${part} ${d.slice(0, 30)}`)}`,
      );
    }
    // What the ghost replaced (owner, 23 December 2026) is nowhere beside it.
    assert.doesNotMatch(html, /class="[^"]*\bwing\b|class="line-art/, `/${path}`);
  }
});

test("every page runs to the screen's edges on a phone lying down", async () => {
  // Without it Safari lays the page between the camera and its twin, and leaves white beside every field.
  for (const path of allPages)
    assert.match(
      await pageHead(path),
      /<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/,
      `/${path}`,
    );
});

test("a page with a filled button of its own says so, and its foot then shows none", async () => {
  for (const path of allPages) {
    const html = await pageHtml(path);
    const [main] = /<main\b[^>]*>[\s\S]*?<\/main>/.exec(html) ?? [];
    assert.ok(main, `/${path} has a main part`);
    assert.equal(
      /^<main\b[^>]* data-acts=""/.test(main),
      /class="btn btn-primary\b/.test(main),
      `/${path}: data-acts goes with a filled button`,
    );
  }
});

test("every picture of the app is in the build, dot for dot as the app draws it", async () => {
  // Owner, 23 December 2026: every picture of the app is of the highest quality. So each is as many
  // whole pixels to a point of the window as it says, and is stored without losing any (webpSize).
  const reel = JSON.parse(await readFile(new URL("../app/film.json", import.meta.url), "utf8"));
  const wanted = new Map();
  assert.deepEqual(reel.densities, [2, 3]);
  for (const density of reel.densities)
    for (const [part, { box }] of Object.entries(reel.parts))
      wanted.set(`film/${part}-${density}.webp`, {
        width: box[2] * density,
        height: box[3] * density,
      });
  // On a phone a chapter ends on an upright picture, with three dots to a pixel at its widest.
  for (const [name, [width, height]] of Object.entries(reel.tall))
    wanted.set(`film/tall-${name}.webp`, { width, height });
  assert.deepEqual(Object.keys(reel.tall).sort(), CHAPTERS.map(({ name }) => name).sort());
  // Nothing is there that nothing shows.
  const folder = new URL("product/", root);
  const files = (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(fileURLToPath(folder), join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    );
  const bot = "link-a-bot.png";
  assert.deepEqual(files.sort(), [...wanted.keys(), bot].sort());
  const { width, height } = pixels(await readFile(new URL(bot, folder)));
  assert.deepEqual([width, height], [880, 1118]);
  assert.ok((await pageHtml("bots")).includes("/product/link-a-bot.png"));

  for (const [file, size] of wanted)
    assert.deepEqual(webpSize(await readFile(new URL(file, folder))), size, file);
  // The film tells its story with every one of its parts, and each chapter ends on its still.
  const told = CHAPTERS.flatMap(({ name, base, moments }) => [
    `still-${name}`,
    ...base,
    ...moments.flatMap(({ show = [] }) => show.map((part) => [part].flat()[0])),
  ]);
  assert.deepEqual([...new Set(told)].sort(), Object.keys(reel.parts).sort());
  const features = await pageHtml("features");
  for (const { name } of CHAPTERS) {
    const still = pictures(features).find((picture) => picture.includes(`/film/still-${name}-`));
    assert.match(still, / width="1440" height="900"/, name);
    for (const density of reel.densities)
      assert.ok(
        still.includes(`/product/film/still-${name}-${density}.webp ${reel.width * density}w`),
        `${name} at ${density}`,
      );
    const [width, height] = reel.tall[name];
    const upright = new RegExp(
      `<source media="[^"]+" srcSet="/product/film/tall-${name}\\.webp"[^>]*>`,
    );
    assert.ok(upright.exec(features)?.[0].includes(` width="${width}" height="${height}"`), name);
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
test("each platform and installation guide link lands on its section", async () => {
  const downloads = await pageHtml("download");
  const anchors = [
    ...(await pageHtml("")).matchAll(/href="\/#(windows|linux|macos|before-you-install)"/g),
  ].map(([, anchor]) => anchor);
  assert.deepEqual([...new Set(anchors)].sort(), [
    "before-you-install",
    "linux",
    "macos",
    "windows",
  ]);
  for (const anchor of anchors) assert.ok(downloads.includes(`id="${anchor}"`), anchor);
});
test("every page links the public repository from its header, menu and footer", async () => {
  for (const path of [
    "",
    "features/",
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
      /<a class="btn btn-quiet nav-github" href="https:\/\/github\.com\/itscool2b\/ghostADE"[^>]*>[\s\S]*?GitHub<\/a>/,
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
  assert.match(headers, /\n\/features\*\n {2}Content-Security-Policy: frame-ancestors 'none'\n/);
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

test("the first script says which system the visitor has, before any other", async () => {
  const home = await pageHtml("");
  const [, first] = /<head>[\s\S]*?<script>([\s\S]*?)<\/script>/.exec(home);
  assert.ok(home.indexOf(first) < home.indexOf('rel="stylesheet"'), "before anything is drawn");
  /** What it writes on the root for a browser that names itself so, however little else it can do. */
  const system = (userAgent) => {
    const documentElement = { dataset: {} };
    runInNewContext(first, {
      document: { documentElement },
      location: { pathname: "/", hash: "" },
      navigator: { userAgent },
      window: {},
    });
    return documentElement.dataset.system;
  };
  for (const [name, agents] of Object.entries({
    Windows: ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0"],
    macOS: ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.1"],
    Linux: [
      "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
      "Mozilla/5.0 (X11; Ubuntu; rv:146.0) Gecko/20100101 Firefox/146.0",
    ],
    // Ghost does not run on these, and each names a desktop's system too.
    undefined: [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
      "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/143.0.0.0 Mobile",
      "Lynx/2.9.2",
    ],
  }))
    for (const agent of agents) assert.equal(String(system(agent)), name, agent);
  // What names the system is printed for each of them and for none (platform.tsx).
  for (const path of ["", "features", "download", "changelog"]) {
    const html = await pageHtml(path);
    for (const name of release ? ["Windows", "macOS", "Linux"] : [])
      assert.ok(html.includes(`data-for="${name}"`), `/${path} has its words for ${name}`);
    assert.equal(html.includes('data-for="all"'), Boolean(release), `/${path} has them for none`);
  }
});

test("Ghost Plus describes both plans and has no links from pages served everywhere", async () => {
  const plus = await pageHtml("plus");
  const lead = /<p class="page-lead">([^<]+)<\/p>/.exec(plus)?.[1];
  // The numbers the site's Worker enforces (apps/web-worker/src/account.rs), and in each plan a
  // place for every computer there may be, with a ghost in those it has.
  const plans = [
    ...plus.matchAll(/<article class="tier" data-plan="(\w+)">([\s\S]*?)<\/article>/g),
  ];
  assert.deepEqual(
    plans.map(([, plan, card]) => [
      plan,
      Number(/(\d+) computers at once/.exec(words(card))?.[1]),
      count(card, '<svg class="place"'),
      count(card, '<svg class="place" data-open=""'),
    ]),
    [
      ["free", 2, 25, 23],
      ["plus", 25, 25, 0],
    ],
  );
  assert.match(
    lead,
    /Remote access is free for now\. From late January or early February 2027, more than 2 computers at once will need a paid plan\. Phones and bots never count\./,
  );
  assert.ok(plus.includes(`<meta name="description" content="${lead}"/>`));
  assert.match(plus, /free Ghost account has room for 25 computers at once/);
  // What counts is a computer: nothing on the page still calls a phone, a bot or an automation a
  // place, and no other number of computers stands beside the plan's own.
  assert.doesNotMatch(words(plus), /connections? at once|[Uu]p to \d+ computers/);
  assert.match(words(plus), /linked bots and automations never count/);
  assert.match(plus, /\$5/);
  assert.match(plus, /\$48 a year/);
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
  for (const path of ["", "features/", "download/", "privacy/", "terms/", "changelog/", "404/"]) {
    const html = await readFile(new URL(`${path}index.html`, root), "utf8");
    assert.doesNotMatch(html, /href="\/(?:signin|signup|account|verify-device)\b/, path);
    assert.doesNotMatch(html, /href="auracode:/, path);
    // The changelog is the project's history, so only its own chrome is held to the wording.
    const text = path === "changelog/" ? html.replace(/<main[\s\S]*<\/main>/, "") : html;
    // The FAQ describes each agent's own sign-in. The site has no account or checkout actions.
    assert.doesNotMatch(
      text,
      /Sign in(?! through your agent)|Sign up|Create (?:your |an )?account|[Ii]nvit/,
      path,
    );
    assert.doesNotMatch(text, /Choose a plan|Subscribe now/i, path);
  }
  const home = await readFile(new URL("index.html", root), "utf8");
  assert.match(home, /free/);
  // The app itself needs no account; remote access needs a free Ghost account, made in the app
  // (docs/accounts.md). The page never says there is no account at all.
  assert.match(
    home,
    /The desktop app is free and MIT licensed\. You only need a Ghost account for remote access\./,
  );
  assert.match(home, /Remote access requires a free Ghost account in the app\./);
  assert.doesNotMatch(home, /There is no Ghost account|without an account/);
  // What will cost something is said before it does (owner, 1 December 2026): remote access is
  // free for now, when and past how many computers that ends, and what never counts.
  assert.match(home, /Is remote access free\?/);
  assert.match(
    home,
    /From late January or early February 2027, more than 2 computers at once will need a paid plan\. Phones and bots never count\./,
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
  // Its worker and what it is as an app are this site's own files.
  assert.match(headers, /; worker-src 'self'; manifest-src 'self'; /);
});

test("the remote page is an app of its own, in the look of the computer it is with", async () => {
  const head = await pageHead("remote");
  assert.deepEqual(head.match(/<link rel="manifest"[^>]*>/g), [
    '<link rel="manifest" href="/remote.webmanifest"/>',
  ]);
  assert.match(head, /<meta name="apple-mobile-web-app-title" content="Ghost"\/>/);
  for (const path of allPages.filter((path) => path !== "remote"))
    assert.deepEqual(
      (await pageHead(path)).match(/<link rel="manifest"[^>]*>/g),
      ['<link rel="manifest" href="/manifest.json"/>'],
      path,
    );
  const read = async (name) => JSON.parse(await readFile(new URL(name, root), "utf8"));
  const { icons } = await read("manifest.json");
  const tokens = await readFile(
    new URL("../../../packages/ui/src/graphite/tokens.css", import.meta.url),
    "utf8",
  );
  const { light, dark } = baseTokens(tokens);
  for (const [name, { window }] of [
    ["remote.webmanifest", light],
    ["remote-dark.webmanifest", dark],
  ]) {
    const { description, ...manifest } = await read(name);
    assert.ok(description, name);
    // One app, whichever of the two a browser reads: they differ in the ground it opens on.
    assert.deepEqual(
      manifest,
      {
        id: "/remote",
        name: "Ghost",
        short_name: "Ghost",
        lang: "en",
        start_url: "/remote",
        scope: "/remote",
        display: "standalone",
        background_color: window,
        theme_color: window,
        icons,
      },
      name,
    );
  }
  // Beside a notification Android draws one colour through what is opaque.
  const { width, height, rgba } = pixels(await readFile(new URL("remote-badge.png", root)));
  assert.deepEqual([width, height], [96, 96]);
  const drawn = Array.from({ length: width * height }, (_, at) => rgba[at * 4 + 3]);
  assert.ok(drawn.some((alpha) => alpha === 255) && drawn[0] === 0, "the ghost on nothing");
});

test("the remote page's own words for where it was, and for an iPhone, are the right ones", async () => {
  // At an address the site had before, the page still answers for a while, and no worker of its own
  // may stay there after it is gone (apps/web-worker/src/lib.rs).
  const worker = await readFile(new URL("../../web-worker/src/lib.rs", import.meta.url), "utf8");
  const former = /const FORMER_HOSTS: &\[&str\] = &\[([^\]]*)\]/.exec(worker)?.[1];
  assert.deepEqual(FORMER_HOSTS, former?.match(/[\w.]+/g));
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15";
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  assert.equal(onApple({ userAgent: iphone, maxTouchPoints: 5 }), true);
  assert.equal(onApple({ userAgent: mac, maxTouchPoints: 5 }), true, "an iPad says it is a Mac");
  assert.equal(onApple({ userAgent: mac, maxTouchPoints: 0 }), false);
  assert.equal(onApple({ userAgent: "Mozilla/5.0 (Linux; Android 16)", maxTouchPoints: 5 }), false);
});

test("a page that is not there says so, on the site's own page", async () => {
  const html = await readFile(new URL("404/index.html", root), "utf8");
  assert.match(html, /<title>Page not found · Ghost<\/title>/);
  assert.match(html, /<meta name="robots" content="noindex"\/>/);
  assert.match(
    html,
    /<h1 class="page-title">This page does not exist\.(?:<!-- -->)? <span class="page-lead">It may have moved\.<\/span><\/h1>/,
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

test("link previews describe the opening and each page gives its own title, line and address", async () => {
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
    assert.equal(
      meta("og:image:alt"),
      "Ghost ADE. Ecosystem for all your agents. Bring your own subscriptions. Free and open source.",
    );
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
  // The manifest has a single fallback colour. The page selects its own browser bar on load.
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
    const { width, height, rgba } = pixels(png);
    assert.equal(`${width}x${height}`, sizes, src);
    // The sheet's white icon, as everywhere (the owner, 27 December 2026).
    const color = (across, down) => {
      const at = (Math.floor(down * height) * width + Math.floor(across * width)) * 4;
      return Buffer.from(rgba).toString("hex", at, at + 3);
    };
    assert.equal(color(0.04, 0.5), "ffffff", `${src} stands on another tile`);
    assert.equal(color(0.5, 0.6), LOGO_COLOR.slice(1), `${src} is drawn in another blue`);
  }
  const vector = await readFile(new URL("favicon.svg", root), "utf8");
  for (const color of [LOGO_TILE, LOGO_COLOR, LOGO_CAP.light])
    assert.ok(vector.includes(`fill="${color}"`), `favicon.svg has no ${color}`);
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
      downloadUrl: `${site}/#download`,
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

test("the assistant guide and discovery text link every named assistant and guide", async () => {
  const text = await readFile(new URL("llms.txt", root), "utf8");
  const html = await pageHtml("bots");
  for (const name of [
    "Grok Bot",
    "Muse",
    "Instinct",
    "Hermes",
    "OpenClaw",
    "Poke",
    "Dots",
    "Claude",
  ]) {
    assert.ok(html.includes(name) && text.includes(name), name);
  }
  for (const path of ["/bots", "/compare", "/from/conductor", "/skill.md"]) {
    assert.ok(text.includes(site + path), path);
  }
});
