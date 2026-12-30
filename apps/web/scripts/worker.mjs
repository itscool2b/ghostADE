// Builds the remote page's worker (app/remote/worker.ts) into the finished site as /remote-sw.js, with
// what it keeps written in: every file the prerendered page needs to open without a network. It runs
// after the site is built, because only then is it known what the page's files are called.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const site = new URL("../build/client/", import.meta.url);
const at = (path) => new URL(`.${path}`, site);

/** What the page and its notifications show that no code of the page names as an asset. */
const PICTURES = ["/icon-192.png", "/remote-badge.png"];

/** Every match of `pattern`, as an address on the site. */
const named = (text, pattern) =>
  [...text.matchAll(pattern)].map(
    ([, path]) => new URL(path, "https://site.invalid/assets/").pathname,
  );

/**
 * What a file of the page asks for. The router's own list names the files of every page of the site,
 * so of code only what is imported counts, and no name that merely stands in it.
 */
function asksFor(path, text) {
  if (path.endsWith(".css")) return named(text, /url\(["']?(\/assets\/[\w./-]+)/g);
  if (!path.endsWith(".js")) return [];
  return [
    ...named(text, /(?:\bfrom|\bimport)\s*\(?\s*["'`](\.\/[\w./-]+\.js)["'`]/g),
    ...named(text, /["'`](\/assets\/[\w./-]+\.(?!js\b|css\b)\w+)["'`]/g),
  ];
}

const page = await readFile(at("/remote/index.html"), "utf8");
const files = new Set(named(page, /(\/assets\/[\w./-]+)/g));
// It grows while it is read: what a file asks for is asked the same.
for (const path of files)
  for (const next of asksFor(path, await readFile(at(path), "utf8"))) files.add(next);
const kept = [...files, ...PICTURES].sort();

/** Stands for the version until the whole worker is known, which is a part of it. */
const UNKNOWN = "version-to-come";
const [{ output }] = await build({
  configFile: false,
  logLevel: "warn",
  define: { FILES: JSON.stringify(kept), VERSION: JSON.stringify(UNKNOWN) },
  build: {
    target: "safari16.4",
    write: false,
    copyPublicDir: false,
    rolldownOptions: {
      input: fileURLToPath(new URL("../app/remote/worker.ts", import.meta.url)),
      output: { format: "iife" },
    },
  },
}).then((built) => [built].flat());
const [{ code }, ...more] = output;
if (more.length > 0 || code.split(UNKNOWN).length !== 2)
  throw new Error("The remote page's worker is not one file with one version.");

const sum = createHash("sha256").update(code).update(page);
for (const path of kept) sum.update(await readFile(at(path)));
const version = sum.digest("hex").slice(0, 16);
await writeFile(
  at("/remote-sw.js"),
  code.replace(UNKNOWN, () => version),
);
