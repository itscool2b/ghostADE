// The remote page as an app: the built page in real browsers, with the worker a development server does
// not have. The site is this file's own: it goes away, changes its version, and is caught between two.
// No native profile, no live relay. Every engine, or those named: node tests/remote-app.mjs webkit
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { settled as atRest } from "../../desktop/scripts/audit.mjs";
import { chromium, firefox, webkit } from "../../desktop/scripts/engines.mjs";

const engines = { chromium, webkit, firefox };
const asked = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(engines);
for (const name of asked) assert.ok(engines[name], `There is no engine ${name}`);
const out = fileURLToPath(new URL("../../../target/remote-app/", import.meta.url));
await mkdir(out, { recursive: true });

const root = resolve(fileURLToPath(new URL("../build/client/", import.meta.url)));
/** What the site's Worker says with an address, by the lines of `_headers` it goes by. */
const RULES = (await readFile(join(root, "_headers"), "utf8")).split("\n\n").map((rule) => {
  const [where, ...lines] = rule.trim().split("\n");
  return {
    covers: (path) => (where.endsWith("*") ? path.startsWith(where.slice(0, -1)) : path === where),
    headers: lines.map((line) =>
      line
        .trim()
        .split(/: (.*)/)
        .slice(0, 2),
    ),
  };
});
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};
const WORKER = "/remote-sw.js";
const versionIn = (worker) => /["'`]([0-9a-f]{16})["'`]/.exec(worker)[1];

/** The built site at one address: what it was asked for, and what it says instead of a file. */
async function openSite() {
  const site = { asked: [], changed: new Map(), origin: "" };
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    site.asked.push(pathname);
    const file = extname(pathname) ? pathname : `${pathname.replace(/\/$/, "")}/index.html`;
    const target = resolve(root, `.${file}`);
    try {
      assert.ok(target.startsWith(root + sep));
      const body = await readFile(target);
      const change = site.changed.get(pathname);
      for (const { covers, headers } of RULES)
        if (covers(pathname)) for (const [name, value] of headers) response.setHeader(name, value);
      response.setHeader("Content-Type", TYPES[extname(target)] ?? "application/octet-stream");
      response.end(change ? change(body.toString("utf8")) : body);
    } catch {
      response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found\n");
    }
  });
  // Node would hang up after five quiet seconds, and a starved browser asks on a connection that is
  // just going.
  server.keepAliveTimeout = 0;
  let port = 0;
  site.comes = () =>
    new Promise((done) =>
      server.listen(port, "127.0.0.1", () => {
        port = server.address().port;
        site.origin = `http://127.0.0.1:${port}`;
        done();
      }),
    );
  site.goes = () =>
    new Promise((done) => {
      server.close(done);
      server.closeAllConnections();
    });
  await site.comes();
  return site;
}

/** Asks again until the answer is yes. (`waitForFunction` takes a promise itself for a yes.) */
async function until(ask, what) {
  const end = Date.now() + 45_000;
  while (!(await ask())) {
    assert.ok(Date.now() < end, what);
    await new Promise((done) => setTimeout(done, 100));
  }
}

/** The browser has a worker of this version, and none on its way. */
const has = (page, version) =>
  until(
    () =>
      page.evaluate(async (name) => {
        const worker = await navigator.serviceWorker.getRegistration("/remote");
        const kept = await caches.has(name);
        return (
          kept && worker?.active?.state === "activated" && !worker.installing && !worker.waiting
        );
      }, `ghost-remote-${version}`),
    `version ${version} is not there`,
  );

const kept = (page) =>
  page.evaluate(async () => {
    const files = [];
    for (const name of await caches.keys())
      for (const { url } of await (await caches.open(name)).keys())
        files.push(new URL(url).pathname);
    return files;
  });

/** Leaves a computer in the browser as pairing does. */
const pair = (page) =>
  page.evaluate(async () => {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(32), "HKDF", false, [
      "deriveKey",
    ]);
    await new Promise((done, fail) => {
      const request = indexedDB.open("auracode-remote", 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore("hosts", { keyPath: "hostId" });
      request.onerror = () => fail(request.error);
      request.onsuccess = () => {
        const work = request.result.transaction("hosts", "readwrite");
        work.objectStore("hosts").put({
          hostId: "AAAAAAAAAAAAAAAAAAAAAA",
          hostName: "Studio",
          deviceId: "device",
          key,
          pairedAt: 1,
          look: { appearance: "dark" },
        });
        work.oncomplete = () => {
          request.result.close();
          done();
        };
      };
    });
  });

const UNPAIRED = "Reach your computer from here.";
/** The later version of the site: its page says so where nobody looks. */
const LATER = "b".repeat(16);
const later = (html) => html.replace("</head>", '<meta name="test-later" content="yes"/></head>');
const isLater = (page) => page.evaluate(() => Boolean(document.querySelector("[name=test-later]")));

async function run(name) {
  const site = await openSite();
  // The whole Chromium: in the small one the other checks run in no page may show a notification.
  const browser = await engines[name].launch(name === "chromium" ? { channel: name } : {});
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  // Opened from a phone's home screen, as Safari tells a page.
  await context.addInitScript(() => {
    if (location.search === "?app") Object.defineProperty(navigator, "standalone", { value: true });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45_000);
  const wrong = [];
  page.on("pageerror", (error) => wrong.push(error.message));
  page.on("console", (message) => {
    if (/content.security.policy/i.test(message.text())) wrong.push(message.text());
  });
  const shot = async (what) => {
    await page.evaluate(() => document.fonts.ready);
    await atRest(page);
    await page.screenshot({ path: join(out, `${name}-${what}.png`), animations: "disabled" });
  };
  const first = versionIn(await readFile(join(root, WORKER), "utf8"));
  const unpaired = page.getByRole("heading", { name: UNPAIRED });
  const { origin } = site;
  try {
    // The first visit fetches the page's own files for the next one, and nothing else of the site.
    await page.goto(`${origin}/remote`);
    await unpaired.waitFor();
    await has(page, first);
    const files = await kept(page);
    assert.ok(files.includes("/remote") && files.length > 20);
    for (const path of files)
      assert.match(path, /^\/(?:remote|assets\/[\w./-]+|icon-192\.png|remote-badge\.png)$/);
    assert.ok(!site.asked.includes("/"), "no other page is fetched");

    // The site is gone, or the phone has no network: the page opens as before.
    await site.goes();
    await page.goto(`${origin}/remote`);
    await unpaired.waitFor();
    await shot("without-site");
    // And with a computer it says itself that it cannot reach it, in that computer's look.
    await pair(page);
    await page.goto(`${origin}/remote`);
    await page.getByText("Your computer is not reachable from here.").waitFor();
    assert.equal(await page.getByRole("heading", { level: 1 }).textContent(), "Studio");
    assert.equal(await page.locator(".remote-list-screen .remote-skeleton").count(), 0);
    assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
    assert.match(
      await page.locator('link[rel="manifest"]').getAttribute("href"),
      /^\/remote-dark\.webmanifest$/,
    );
    await shot("not-reachable");
    await page.evaluate(
      () =>
        new Promise((done) => {
          indexedDB.deleteDatabase("auracode-remote").onsuccess = done;
        }),
    );

    // The relay's answers and the site's other files pass by the worker.
    await site.comes();
    site.asked.length = 0;
    await page.goto(`${origin}/remote?app`);
    await unpaired.waitFor();
    for (const path of ["/api/remote/v1/client/none", "/changelog", "/icon-512.png"]) {
      await page.evaluate((path) => fetch(path), path);
      assert.ok(site.asked.includes(path), `${path} is asked of the site`);
    }
    assert.deepEqual((await kept(page)).sort(), files.sort());
    // As an app the page leads nowhere it cannot come back from.
    assert.equal(await page.locator("main a[href]").count(), 0);

    // A new version of the site comes while somebody types. It is fetched, and waits.
    site.changed.set(WORKER, (code) => code.replace(first, () => LATER));
    site.changed.set("/remote", later);
    await page.goto(`${origin}/remote?app`);
    const field = page.getByRole("textbox", { name: "Pairing link" });
    await field.pressSequentially("half a li");
    await has(page, LATER);
    await field.pressSequentially("nk");
    assert.equal(await field.inputValue(), "half a link", "nothing changed under their hands");
    assert.equal(await isLater(page), false);
    await page.goto(`${origin}/remote?app`);
    await unpaired.waitFor();
    assert.equal(await isLater(page), true, "the next start is the new version's");

    // Caught between two versions: this worker is not of the page the site has, and is not taken.
    site.changed.set(WORKER, (code) => code.replace(first, () => "c".repeat(16)));
    site.changed.set("/remote", (html) =>
      html.replace(/\/assets\/remote-[\w-]+\.js/, "/assets/remote-Another1.js"),
    );
    site.asked.length = 0;
    await page.goto(`${origin}/remote`);
    await unpaired.waitFor();
    await until(() => site.asked.includes("/remote"), "the page is not asked for");
    await has(page, LATER);
    assert.equal(await page.evaluate(() => caches.has(`ghost-remote-${"c".repeat(16)}`)), false);
    await page.goto(`${origin}/remote`);
    await unpaired.waitFor();
    assert.equal(await isLater(page), true, "and the page there is goes on");

    if (name === "chromium") await chromiumAlone(context, page, origin);
    assert.deepEqual(wrong, []);
    console.log(`${name}: the page as an app`);
  } catch (error) {
    await shot("unexpected").catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await site.goes();
  }
}

/** What Chromium alone lets a check ask for: whether it takes the page for an app, and a message. */
async function chromiumAlone(context, page, origin) {
  const session = await context.newCDPSession(page);
  for (const look of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: look });
    const manifest = page.locator(
      `link[rel="manifest"][href="/remote${look === "dark" ? "-dark" : ""}.webmanifest"]`,
    );
    await manifest.waitFor({ state: "attached" });
    const { errors, url } = await session.send("Page.getAppManifest");
    assert.deepEqual([errors, new URL(url).pathname], [[], await manifest.getAttribute("href")]);
    const { installabilityErrors } = await session.send("Page.getInstallabilityErrors");
    // A check's window is a private one, which installs nothing whatever a page is.
    assert.deepEqual(
      installabilityErrors.map(({ errorId }) => errorId).filter((id) => id !== "in-incognito"),
      [],
    );
  }

  await context.grantPermissions(["notifications"], { origin });
  const registered = new Promise((done) =>
    session.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const ours = registrations.find(({ scopeURL }) => scopeURL === `${origin}/remote`);
      if (ours) done(ours.registrationId);
    }),
  );
  await session.send("ServiceWorker.enable");
  const registrationId = await registered;
  const news = {
    v: 1,
    id: "n1",
    at: Date.now(),
    computer: "AAAAAAAAAAAAAAAAAAAAAA",
    host: "Studio",
    kind: "asking",
    chat: "c1",
    title: "Fix the login form",
    project: "orbit",
    agent: "Codex",
    line: "Run pnpm test?",
  };
  const tell = (patch) =>
    session.send("ServiceWorker.deliverPushMessage", {
      origin,
      registrationId,
      data: JSON.stringify({ ...news, ...patch }),
    });
  const standing = () =>
    page.evaluate(async () => {
      const worker = await navigator.serviceWorker.ready;
      return (await worker.getNotifications()).map(({ title, body, tag }) => [title, body, tag]);
    });
  const stands = (...expected) =>
    until(async () => isDeepStrictEqual(await standing(), [expected]), expected.join(", "));
  const tag = "AAAAAAAAAAAAAAAAAAAAAA:c1";
  await tell({});
  await stands("Fix the login form", "Run pnpm test?\norbit · Codex", tag);
  await tell({ id: "n2", at: news.at + 1, kind: "finished", line: "All tests pass." });
  await stands("Fix the login form", "All tests pass.\norbit · Codex", tag);

  // Pressed with no page open, it opens one. A person's press alone may open a window, so what the
  // worker asks of the browser is written down.
  const [worker] = context.serviceWorkers();
  await page.goto("about:blank");
  const opened = await worker.evaluate(async (tag) => {
    const windows = [];
    Object.defineProperty(self.clients, "openWindow", {
      value: async (path) => void windows.push(path),
    });
    const [notification] = await self.registration.getNotifications({ tag });
    const event = new NotificationEvent("notificationclick", { notification });
    const work = [];
    Object.defineProperty(event, "waitUntil", { value: (one) => work.push(one) });
    self.dispatchEvent(event);
    await Promise.all(work);
    return { windows, left: (await self.registration.getNotifications()).length };
  }, tag);
  assert.deepEqual(opened, { windows: ["/remote"], left: 0 });
}

for (const name of asked) await run(name);
