/**
 * Pictures of every preview surface, for looking at a change before it is called done
 * (docs/developing-in-ghost.md, "Looks"). It asserts nothing. Each run writes
 * target/shots/<label>/<surface>-<theme>.png and then target/shots/index.html, a sheet that sets
 * every label found there side by side, so a "before" and an "after" can be read as pairs.
 *
 *   node apps/desktop/scripts/shots.mjs --label before
 *   node apps/desktop/scripts/shots.mjs --label after --only settings,remote
 *   node apps/desktop/scripts/shots.mjs --label after --themes dark
 *   node apps/desktop/scripts/shots.mjs --label small --size 960x640
 *   pnpm check:shots --only images,settings-chats --reduced-motion
 *
 * `--only` takes surface names or their beginnings.
 * In check mode a missing picture fails the run and Check keeps the sheet with browser evidence.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "./engines.mjs";
import { freePort } from "./preview-server.mjs";
import { address, SURFACES, settle, shown } from "./surfaces.mjs";

const args = process.argv.slice(2);
const checking = args.includes("--check");
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};
const label = flag("label", "now");
const only = (flag("only", "") || "").split(",").filter(Boolean);
const themes = flag("themes", "dark,light").split(",").filter(Boolean);
/** A free one, so that two runs never look at each other's pages. */
const port = Number(flag("port", "")) || (await freePort());
const workers = Number(flag("workers", "4"));

const [width, height] = flag("size", "1440x900").split("x").map(Number);
if (!(width > 0 && height > 0)) throw new Error("--size is a width and a height, as in 960x640");
const WINDOW = { width, height };
/** For what scrolls: the same width, and as much of it as there is to see. */
const TALL = { width, height: Math.max(1700, height) };

const wanted = SURFACES.filter(
  (surface) => only.length === 0 || only.some((part) => surface.name.startsWith(part)),
);
if (wanted.length === 0) {
  console.error(`No surface matches --only ${only.join(",")}`);
  process.exit(1);
}

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const origin = `http://127.0.0.1:${port}`;
const root = resolve(app, checking ? "../../target/shots-browser" : "../../target/shots");
const out = resolve(root, label);
const server = spawn(
  process.execPath,
  [
    resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js"),
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--strictPort",
  ],
  { cwd: app, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
);
let output = "";
for (const stream of [server.stdout, server.stderr])
  stream.on("data", (part) => {
    output = (output + part).slice(-8192);
  });

const failures = [];
async function take(context, surface, theme) {
  const page = await context.newPage();
  try {
    await page.route("**/*", (route) =>
      new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
    );
    await page.goto(address(origin, surface, theme), { waitUntil: "load", timeout: 60_000 });
    await shown(page, theme);
    await settle(page);
    if (surface.steps) {
      await surface.steps(page);
      // A click leaves the pointer where it was, over whatever the next view puts there.
      if (!surface.hover) await page.mouse.move(0, 0);
      await settle(page);
    }
    await page.screenshot({ path: resolve(out, `${surface.name}-${theme}.png`) });
    if (surface.tall) {
      await page.setViewportSize(TALL);
      await settle(page);
      await page.screenshot({ path: resolve(out, `${surface.name}-tall-${theme}.png`) });
    }
  } catch (error) {
    failures.push(`${surface.name} (${theme}): ${String(error.message ?? error).split("\n")[0]}`);
  } finally {
    await page.close();
  }
}

/** One sheet over every label in target/shots: a row per picture, a column per label. */
async function sheet() {
  const labels = [];
  const names = new Set();
  const held = new Map();
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const files = (await readdir(resolve(root, entry.name))).filter((file) =>
      file.endsWith(".png"),
    );
    if (files.length === 0) continue;
    labels.push(entry.name);
    held.set(entry.name, new Set(files));
    for (const file of files) names.add(file);
  }
  labels.sort((a, b) => (a === "before" ? -1 : b === "before" ? 1 : a.localeCompare(b)));
  const rows = [...names]
    .sort()
    .map(
      (file) =>
        `<section id="${file}"><h2>${file.replace(/\.png$/, "")}</h2><div>${labels
          .map((name) =>
            held.get(name).has(file)
              ? `<figure><figcaption>${name}</figcaption><a href="${name}/${file}"><img loading="lazy" src="${name}/${file}" alt=""></a></figure>`
              : `<figure><figcaption>${name}</figcaption><p>none</p></figure>`,
          )
          .join("")}</div></section>`,
    )
    .join("\n");
  await writeFile(
    resolve(root, "index.html"),
    `<!doctype html><meta charset="utf-8"><title>Ghost shots</title><style>
body{margin:24px;background:#222;color:#ddd;font:13px system-ui}
h2{font-size:13px;font-weight:500;margin:28px 0 8px}
section>div{display:flex;gap:12px;align-items:flex-start}
figure{margin:0;flex:1;min-width:0}
figcaption{color:#999;margin-bottom:4px}
img{display:block;width:100%;border:1px solid #444}
</style>
${rows}
`,
  );
}

try {
  await mkdir(out, { recursive: true });
  let ready = false;
  for (let i = 0; i < 300; i++) {
    if (server.exitCode !== null) throw new Error(output);
    try {
      ready = (await fetch(origin)).ok;
    } catch {}
    if (ready) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  if (!ready) throw new Error(output || "vite did not start");
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: WINDOW,
      reducedMotion: args.includes("--reduced-motion") ? "reduce" : "no-preference",
    });
    const queue = wanted.flatMap((surface) => themes.map((theme) => [surface, theme]));
    let done = 0;
    await Promise.all(
      Array.from({ length: workers }, async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
          await take(context, job[0], job[1]);
          done += 1;
          if (done % 20 === 0) console.log(`${done} taken`);
        }
      }),
    );
    console.log(`${done} surfaces taken into ${out}`);
  } finally {
    await browser.close();
  }
  await sheet();
  if (failures.length > 0) {
    console.log(`${failures.length} could not be taken:`);
    for (const line of failures) console.log(`  ${line}`);
    if (checking) process.exitCode = 1;
  }
} finally {
  server.kill();
}
