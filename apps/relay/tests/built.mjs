// The relay's built Worker, as the Workers runtime loads it: its code, and the files it is bundled with.
import { readdir, readFile } from "node:fs/promises";

const folder = new URL("../build/", import.meta.url);

/** The modules `pnpm run worker:build` made, for Miniflare. */
export async function built(entry) {
  const assets = (await readdir(folder)).filter(
    (name) => name.endsWith(".woff2") || name.endsWith("-skill.md"),
  );
  return [
    ...(entry ? [{ type: "ESModule", path: "entry.js", contents: entry }] : []),
    {
      type: "ESModule",
      path: "index.js",
      contents: await readFile(new URL("index.js", folder), "utf8"),
    },
    ...(await Promise.all(
      assets.map(async (name) => ({
        type: name.endsWith("-skill.md") ? "Text" : "Data",
        path: name,
        contents: await readFile(
          new URL(name, folder),
          name.endsWith("-skill.md") ? "utf8" : undefined,
        ),
      })),
    )),
  ];
}
