/**
 * The development server a check looks at. The runner (browser-checks.mjs) has one for each of its
 * lanes and names it in `CHECK_URL`; `--server` names another; and a check run by itself gets one of
 * its own, on a port nobody has, so two checks never meet on one.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A port that is free on this computer. */
export const freePort = () =>
  new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/**
 * The server a check was given, or one of its own.
 *
 * @param {string} [given] its address, else what `CHECK_URL` names
 * @returns {Promise<{ url: string, said: () => string, close: () => void }>} its address without a
 *   slash at the end, the last of what an own server said, and how to end that one
 */
export async function previewServer(given = process.env.CHECK_URL) {
  let own;
  let said = "";
  let url = given?.replace(/\/$/, "");
  if (!url) {
    const port = String(await freePort());
    const vite = createRequire(import.meta.url).resolve("vite/package.json");
    url = `http://127.0.0.1:${port}`;
    own = spawn(
      process.execPath,
      [
        resolve(dirname(vite), "bin/vite.js"),
        "--host",
        "127.0.0.1",
        "--port",
        port,
        "--strictPort",
      ],
      { cwd: app, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    for (const stream of [own.stdout, own.stderr])
      stream.on("data", (data) => {
        said = (said + data).slice(-8192);
      });
    // However the check ends, its server ends with it, and none is kept alive by it.
    for (const held of [own, own.stdout, own.stderr]) held.unref();
    process.once("exit", () => own.kill());
  }
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (own && own.exitCode !== null) break;
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(20_000) })).ok)
        return { url, said: () => said, close: () => own?.kill() };
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`The preview server did not start at ${url}.\n${said}`);
}

let shared;
/** The address alone, of the one server this whole check looks at. */
export const previewUrl = async () => {
  shared ??= previewServer();
  return (await shared).url;
};
