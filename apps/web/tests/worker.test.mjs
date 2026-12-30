// The remote page's worker as the build made it (/remote-sw.js), in a browser that is stood in for:
// what it keeps, what it answers, and what it does with what a computer sent.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const root = new URL("../build/client/", import.meta.url);
const ORIGIN = "https://onghost.dev";
const code = await readFile(new URL("remote-sw.js", root), "utf8");
const html = await readFile(new URL("remote/index.html", root), "utf8");
const VERSION = /["'`]([0-9a-f]{16})["'`]/.exec(code)?.[1];

const pathOf = (request) => new URL(request.url ?? request, ORIGIN).pathname;

/** What a browser keeps for the site between two visits, and across workers. */
const storage = () => {
  const caches = new Map();
  const cache = (name) => ({
    put: async (path, response) => {
      const headers = Object.fromEntries(response.headers);
      caches.get(name)?.set(pathOf(path), { body: await response.arrayBuffer(), headers });
    },
  });
  const found = (kept, path) => {
    const held = kept?.get(path);
    return held && new Response(held.body, { headers: held.headers });
  };
  return {
    caches,
    api: {
      open: async (name) => {
        if (!caches.has(name)) caches.set(name, new Map());
        return cache(name);
      },
      keys: async () => [...caches.keys()],
      delete: async (name) => caches.delete(name),
      match: async (request, { cacheName } = {}) => {
        const path = pathOf(request);
        const kept = cacheName ? [caches.get(cacheName)] : [...caches.values()];
        return kept.map((one) => found(one, path)).find(Boolean);
      },
    },
  };
};

/** A browser with this worker in it: `site` answers what it fetches, `windows` are its pages. */
function browser({ kept = storage(), site = fromBuild, windows = [], source = code } = {}) {
  const listeners = new Map();
  const asked = [];
  let shown = [];
  let badge = null;
  const opened = [];
  let skipped = false;
  const registration = {
    getNotifications: async ({ tag } = {}) => shown.filter((one) => !tag || one.tag === tag),
    showNotification: async (title, options) => {
      const one = {
        title,
        ...options,
        close: () => {
          shown = shown.filter((other) => other !== one);
        },
      };
      shown = [...shown.filter((other) => other.tag !== one.tag), one];
    },
  };
  const self = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    location: new URL(`${ORIGIN}/remote-sw.js`),
    registration,
    skipWaiting: async () => {
      skipped = true;
    },
    clients: {
      matchAll: async () => windows,
      openWindow: async (path) => void opened.push(path),
    },
  };
  const timers = [];
  runInContext(
    source,
    createContext({
      self,
      caches: kept.api,
      navigator: {
        setAppBadge: async (count) => {
          badge = count;
        },
        clearAppBadge: async () => {
          badge = null;
        },
      },
      fetch: async (request, options) => {
        const path = pathOf(request);
        asked.push([path, options?.cache]);
        return site(path);
      },
      setTimeout: (work) => void timers.push(work),
      URL,
      Response,
      Headers,
    }),
  );
  /** Tells the worker what happened, and waits until it is through with it. */
  const tells = async (type, event = {}) => {
    const work = [];
    let answer;
    listeners.get(type)({
      ...event,
      waitUntil: (one) => work.push(one),
      respondWith: (one) => {
        answer = one;
      },
    });
    await Promise.all(work);
    return answer;
  };
  return {
    asked,
    kept,
    opened,
    get shown() {
      return shown;
    },
    get badge() {
      return badge;
    },
    get skipped() {
      return skipped;
    },
    install: () => tells("install"),
    activate: () => tells("activate"),
    /** What it answers a page of the browser, or nothing: then the browser asks the site itself. */
    get: async (path, { mode = "no-cors", method = "GET", origin = ORIGIN } = {}) =>
      tells("fetch", { request: { url: `${origin}${path}`, mode, method } }),
    push: (payload) =>
      tells("push", {
        data: payload === undefined ? null : { text: () => JSON.stringify(payload) },
      }),
    press: (notification) => tells("notificationclick", { notification }),
    close: (notification) => {
      notification.close();
      return tells("notificationclose", { notification });
    },
    later: async () => {
      for (const work of timers.splice(0)) await work();
      await new Promise((done) => setTimeout(done, 5));
    },
  };
}

async function fromBuild(path) {
  const file = new URL(path === "/remote" ? "remote/index.html" : path.slice(1), root);
  return existsSync(file)
    ? new Response(await readFile(file), { headers: { "cache-control": "no-store" } })
    : new Response("Not found\n", { status: 404 });
}

/** The same worker of a later build of the site, whose files are all new or all the same. */
const later = (version) => code.replace(VERSION, () => version);

/* ----------------------------------------------------------------------- what it keeps */

test("it keeps every file the page opens with, and nothing of the rest of the site", async () => {
  assert.match(VERSION ?? "", /^[0-9a-f]{16}$/);
  const { kept, asked, skipped, ...one } = await installed();
  assert.equal(one.browser.skipped, true, "it takes over at the next start, not a visit later");
  assert.deepEqual([...kept.caches.keys()], [`ghost-remote-${VERSION}`]);
  const held = new Set(kept.caches.get(`ghost-remote-${VERSION}`).keys());
  assert.ok(held.has("/remote") && held.has("/icon-192.png") && held.has("/remote-badge.png"));
  const needs = new Set(html.match(/\/assets\/[\w./-]+/g));
  for (const sheet of [...needs].filter((path) => path.endsWith(".css")))
    for (const [, path] of (await readFile(new URL(sheet.slice(1), root), "utf8")).matchAll(
      /url\(["']?(\/assets\/[^"')]+)/g,
    ))
      needs.add(path);
  assert.ok(needs.size > 20);
  for (const path of needs) assert.ok(held.has(path), `${path} is not kept`);
  // The page came anew from the site, whatever the browser had of it.
  assert.deepEqual(
    asked.filter(([path]) => path === "/remote"),
    [["/remote", "no-store"]],
  );
  for (const path of held) {
    assert.match(path, /^\/(?:remote$|assets\/|icon-192\.png$|remote-badge\.png$)/);
    assert.doesNotMatch(path, /\/assets\/(?:home|download|features|changelog|admin)-/);
  }
});

async function installed(options) {
  const one = browser(options);
  await one.install();
  await one.activate();
  return { browser: one, kept: one.kept, asked: one.asked };
}

test("a version is kept whole or not at all, and only with a page that is its own", async () => {
  const kept = storage();
  await installed({ kept });
  const files = [...kept.caches.values()][0];
  const without = (gone) => async (path) =>
    path === gone ? new Response("Not found\n", { status: 404 }) : fromBuild(path);
  // An icon is fetched anew for each version; a file named after what is in it is not.
  await assert.rejects(
    browser({ kept, source: later("b".repeat(16)), site: without("/icon-192.png") }).install(),
  );
  assert.deepEqual([...kept.caches.keys()], [`ghost-remote-${VERSION}`]);
  // While the site changes, the page can be one version and this worker another.
  const ahead = async (path) =>
    path === "/remote"
      ? new Response(html.replace(/\/assets\/remote-[\w-]+\.js/, "/assets/remote-Another1.js"))
      : fromBuild(path);
  await assert.rejects(browser({ kept, source: later("c".repeat(16)), site: ahead }).install());
  await assert.rejects(
    browser({ kept, source: later("d".repeat(16)), site: without("/remote") }).install(),
  );
  assert.deepEqual([...kept.caches.keys()], [`ghost-remote-${VERSION}`]);
  assert.equal([...kept.caches.values()][0], files);
});

test("the next version takes what is the same from this one, and the one before it stays", async () => {
  const kept = storage();
  await installed({ kept });
  const second = await installed({ kept, source: later("b".repeat(16)) });
  assert.deepEqual(
    second.asked.map(([path]) => path).sort(),
    ["/icon-192.png", "/remote", "/remote-badge.png"],
    "nothing is fetched twice",
  );
  assert.deepEqual(
    [...kept.caches.keys()],
    [VERSION, "b".repeat(16)].map((version) => `ghost-remote-${version}`),
  );
  await installed({ kept, source: later("c".repeat(16)) });
  assert.deepEqual(
    [...kept.caches.keys()],
    ["b".repeat(16), "c".repeat(16)].map((version) => `ghost-remote-${version}`),
  );
});

/* --------------------------------------------------------------------- what it answers */

test("it answers for the page and its own files alone, never for the relay or another page", async () => {
  const { browser: one, asked } = await installed();
  asked.length = 0;
  for (const path of ["/remote", "/remote/", "/remote?relay=x"]) {
    const page = await one.get(path, { mode: "navigate" });
    assert.equal(await (await page).text(), html, path);
  }
  const script = /\/assets\/remote-[\w-]+\.js/.exec(html)[0];
  assert.equal((await one.get(script)).status, 200);
  assert.equal((await one.get("/icon-192.png")).status, 200);
  assert.deepEqual(asked, [], "all of it without a network");
  // An older page may still ask for a file this version does not have.
  assert.equal((await one.get("/assets/gone-Abcdefgh.js")).status, 404);
  assert.deepEqual(
    asked.map(([path]) => path),
    ["/assets/gone-Abcdefgh.js"],
  );
  for (const [path, how] of [
    ["/", { mode: "navigate" }],
    ["/download", { mode: "navigate" }],
    ["/remotely", { mode: "navigate" }],
    ["/remote/other", { mode: "navigate" }],
    ["/api/remote/v1/client/abc", {}],
    ["/api/remote/v1/client/abc", { mode: "navigate" }],
    ["/remote.webmanifest", { mode: "cors" }],
    ["/remote-sw.js", { mode: "same-origin" }],
    ["/remote", { mode: "cors" }],
    ["/remote", { mode: "navigate", method: "POST" }],
    ["/remote", { mode: "navigate", origin: "https://example.test" }],
    [script, { origin: "https://example.test" }],
  ])
    assert.equal(await one.get(path, how), undefined, `${path} ${JSON.stringify(how)}`);
  assert.equal(asked.length, 1);
});

test("the page it keeps is as the site sends it, and made anew", async () => {
  const { browser: one } = await installed({
    site: async (path) => {
      const answer = await fromBuild(path);
      if (path !== "/remote") return answer;
      const headers = {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "default-src 'self'",
        "content-encoding": "br",
        "content-length": "7",
      };
      return new Response(await answer.text(), { headers });
    },
  });
  const page = await one.get("/remote", { mode: "navigate" });
  assert.equal(page.headers.get("content-security-policy"), "default-src 'self'");
  assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
  // What was packed on its way is not packed any more.
  assert.deepEqual(
    [page.headers.get("content-encoding"), page.headers.get("content-length")],
    [null, null],
  );
});

/* ------------------------------------------------------------------ what it says and opens */

const news = (patch) => ({
  v: 1,
  id: "n1",
  at: 1_000,
  host: "Studio",
  computer: "h1",
  kind: "asking",
  chat: "c1",
  title: "Fix the login form",
  project: "orbit",
  agent: "Codex",
  line: "Run pnpm test?",
  ...patch,
});

test("what a computer sent is said, one for each chat, and counted on the icon", async () => {
  const one = browser();
  await one.push(news());
  await one.push(news({ id: "n2", chat: "c2", title: "Another" }));
  assert.equal(one.badge, 2);
  const [first] = one.shown;
  assert.deepEqual(
    [first.title, first.body, first.tag, first.icon, first.badge, first.silent, first.renotify],
    [
      "Fix the login form",
      "Run pnpm test?\norbit · Codex",
      "h1:c1",
      "/icon-192.png",
      "/remote-badge.png",
      false,
      true,
    ],
  );
  // The next word on a chat takes the place of the one before.
  await one.push(news({ id: "n3", at: 2_000, kind: "finished", line: "All tests pass." }));
  assert.deepEqual(
    one.shown.map(({ tag, body }) => [tag, body.split("\n")[0]]),
    [
      ["h1:c2", "Run pnpm test?"],
      ["h1:c1", "All tests pass."],
    ],
  );
  assert.equal(one.badge, 1);
  // Closed by hand it is counted no more.
  await one.close(one.shown[0]);
  assert.equal(one.badge, null);
});

test("one that was overtaken on its way does not take back what is newer", async () => {
  const one = browser();
  await one.push(news({ id: "n2", at: 2_000, kind: "finished", line: "All tests pass." }));
  await one.push(news({ id: "n1", at: 1_000 }));
  const [shown, ...more] = one.shown;
  assert.equal(more.length, 0);
  assert.equal(shown.body, "All tests pass.\norbit · Codex");
  assert.deepEqual([shown.silent, shown.renotify], [true, false], "said again without a sound");
});

test("that something was answered is said quietly, and goes by itself", async () => {
  const one = browser();
  await one.push(news());
  await one.push(news({ id: "n2", at: 2_000, kind: "resolved", line: undefined }));
  const [over] = one.shown;
  assert.equal(over.body, "Answered on the computer.\norbit · Codex");
  assert.deepEqual([over.silent, over.renotify, one.badge], [true, false, null]);
  await one.later();
  assert.deepEqual(one.shown, []);
  // Newer news of the chat stays.
  await one.push(news({ id: "n3", at: 3_000, kind: "resolved" }));
  await one.push(news({ id: "n4", at: 4_000 }));
  await one.later();
  assert.equal(one.shown.length, 1);
});

test("every message shows something, also one it cannot read", async () => {
  for (const payload of [undefined, 7, {}, { id: "n1" }]) {
    const one = browser();
    await one.push(payload);
    assert.deepEqual(
      one.shown.map(({ title, body }) => [title, body]),
      [["Ghost", "Something changed on your computer."]],
    );
  }
  const one = browser();
  await one.push(news({ kind: "a_kind_of_tomorrow", line: undefined }));
  assert.equal(one.shown[0].body, "Something changed on your computer.\norbit · Codex");
});

const window = (path, patch = {}) => {
  const told = [];
  const page = {
    url: `${ORIGIN}${path}`,
    focused: false,
    visibilityState: "hidden",
    told,
    fronts: 0,
    postMessage: (message) => told.push(structuredClone(message)),
    focus: async () => {
      page.fronts++;
      return page;
    },
    ...patch,
  };
  return page;
};

test("a press goes to the page that is open, and opens one when there is none", async () => {
  const [home, back, front] = [
    window("/", { focused: true }),
    window("/remote"),
    window("/remote/", { visibilityState: "visible" }),
  ];
  const one = browser({ windows: [home, back, front] });
  await one.push(news());
  // The pages hear that it came up: the one that shows the chat takes it away.
  const came = { ghost: "news", tag: "h1:c1" };
  assert.deepEqual(
    [home, back, front].map(({ told }) => told),
    [[], [came], [came]],
  );
  await one.press(one.shown[0]);
  assert.deepEqual([home.fronts, back.fronts, front.fronts], [0, 0, 1]);
  assert.deepEqual(front.told.at(-1), { ghost: "next" });
  assert.deepEqual([one.opened, one.shown, one.badge], [[], [], null]);

  const alone = browser();
  await alone.push(news());
  await alone.press(alone.shown[0]);
  assert.deepEqual(alone.opened, ["/remote"], "and no address says which chat");
  // A browser that does not let it bring its page to the front opens another.
  const stuck = window("/remote", { focus: async () => Promise.reject(new Error("not now")) });
  const refused = browser({ windows: [stuck] });
  await refused.push(news());
  await refused.press(refused.shown[0]);
  assert.deepEqual(refused.opened, ["/remote"]);
});
