/**
 * What the picture scripts share (product-images.mjs, readme-images.mjs): the desktop's own
 * development preview to photograph, a browser that draws it as the app does, and files that lose
 * nothing. Every picture is the app as it renders, at two pixels to a point, never enlarged and
 * never drawn again at another size. The preview runs on fixtures: no agent, no prompt, nothing
 * fetched.
 */
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import sharp from "sharp";

export const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const root = resolve(web, "../..");
/** Pixels to a point of the window. */
export const DENSITY = 2;

/**
 * A browser for pictures. Without WebGL a terminal keeps its plain renderer: with it, xterm's
 * letters come out at several times their size at two pixels to a point. And letters are smoothed
 * in grey: smoothed for one screen's stripes, as Windows does, they have colored edges on another.
 */
export const launch = () =>
  chromium.launch({ args: ["--disable-webgl", "--disable-webgl2", "--disable-lcd-text"] });

/**
 * The desktop's development server: the one at `server`, or one of our own on 127.0.0.1:1427
 * until `stop`.
 */
export async function preview(server) {
  if (server) return { url: server, stop: () => {} };
  const desktop = resolve(root, "apps/desktop");
  const require = createRequire(resolve(desktop, "package.json"));
  const vite = resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js");
  const url = "http://127.0.0.1:1427";
  const own = spawn(
    process.execPath,
    [vite, "--host", "127.0.0.1", "--port", "1427", "--strictPort"],
    { cwd: desktop, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  for (const stream of [own.stdout, own.stderr])
    stream.on("data", (data) => {
      output = (output + data).slice(-8192);
    });
  for (let attempt = 0; attempt < 150; attempt++) {
    if (own.exitCode !== null) throw new Error(output);
    const up =
      /ready in/i.test(output) &&
      (await fetch(`${url}/?preview=settled`).then(
        (response) => response.ok,
        () => false,
      ));
    if (up) return { url, stop: () => own.kill() };
    await new Promise((done) => setTimeout(done, 100));
  }
  own.kill();
  throw new Error(`The desktop preview did not start at ${url}.\n${output}`);
}

/** A window of this many points in one appearance, standing still. */
export async function sitting(browser, { width, height }, appearance) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: DENSITY,
    reducedMotion: "reduce",
    colorScheme: appearance,
    locale: "en-US",
    timezoneId: "America/New_York",
  });
  return context.newPage();
}

/**
 * Photographs a page that stands still at any number of pixels to a point: the page is drawn anew
 * for each, as it would be on such a screen, so no picture is ever another one made smaller.
 */
export async function photographer(page) {
  const session = await page.context().newCDPSession(page);
  const { width, height } = page.viewportSize();
  return async (density) => {
    await session.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: density,
      mobile: false,
    });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await page.waitForTimeout(320);
    const { data } = await session.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    return Buffer.from(data, "base64");
  };
}

/** Opens a preview, and waits until it has joined and its fonts are in. */
export async function open(page, address, { composer = true } = {}) {
  await page.goto(address);
  // A plan waiting for review docks in the composer's place, so the box is only attached.
  if (composer) await page.getByTestId("composer-input").waitFor({ state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  await rest(page);
  await page.waitForTimeout(1200);
}

/** Nothing under the hand or focused: no hover fill, no focus ring, no tooltip. */
export async function rest(page) {
  const { width, height } = page.viewportSize();
  await page.mouse.move(width - 1, height - 1);
  await page.evaluate(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null,
  );
  await page.waitForTimeout(400);
}

/** The fixtures' own names, as the app's pictures say them: its first name is the repository's now. */
export async function rename(page) {
  await page.evaluate(() => {
    const names = {
      auracode: "ghost",
      "First model": "Default",
      "Synthetic fixture: no vendor command can run here.": "Up to date",
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const [from, to] of Object.entries(names))
        if (node.nodeValue?.includes(from)) node.nodeValue = node.nodeValue.replaceAll(from, to);
  });
}

/**
 * Writes a photograph as WebP, dot for dot. With a `radius` (in points) its corners are cut out,
 * so whatever page it lies on shows round them, and its edge has the hairline of its appearance.
 * Where a picture has no ground of its own, it keeps none.
 */
export async function keep(file, photograph, { radius, appearance } = {}) {
  await mkdir(dirname(file), { recursive: true });
  let picture = sharp(photograph);
  if (radius) {
    const { width, height } = await picture.metadata();
    const r = radius * DENSITY;
    const shape = (attributes) =>
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect ${attributes}/></svg>`,
      );
    const line = appearance === "dark" ? "255,255,255,0.14" : "0,0,0,0.12";
    const rim = shape(
      `x="1" y="1" width="${width - 2}" height="${height - 2}" rx="${r - 1}" fill="none" stroke="rgba(${line})" stroke-width="2"`,
    );
    const cut = shape(`width="${width}" height="${height}" rx="${r}"`);
    picture = sharp(
      await picture
        .ensureAlpha()
        .composite([{ input: rim }, { input: cut, blend: "dest-in" }])
        .png()
        .toBuffer(),
    );
  } else if ((await picture.stats()).isOpaque) picture = picture.removeAlpha();
  const bytes = await picture.webp({ lossless: true, effort: 6 }).toBuffer();
  await writeFile(file, bytes);
  return bytes.length;
}
