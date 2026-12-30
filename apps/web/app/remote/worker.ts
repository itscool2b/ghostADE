/**
 * The remote page's worker, which the browser keeps when the page is closed: `/remote-sw.js`, built
 * by scripts/worker.mjs, for `/remote` alone.
 *
 * It keeps the page's own files, so the page opens at once and without a network, and says itself
 * that the computer cannot be reached. It answers for nothing else: no other page of the site, and
 * never the relay, whose words are sealed and pass by. A new version of the site is fetched whole
 * behind the page and shown the next time the page starts, so nothing changes under a person's
 * hands, and what an open page may still ask for stays until the version after.
 *
 * It shows what a computer sealed for this browser (news.ts). The push service and the relay carry
 * it without reading it; the browser itself opens it before it wakes this worker.
 *
 * The site always has this file. A browser that has the worker goes on opening the page out of it,
 * whatever becomes of the page: to take it back, ship one that removes itself.
 */

import { keep } from "./kept.ts";
import {
  countAsking,
  type News,
  newsFrom,
  newsOf,
  notifications,
  type Told,
  tagOf,
  wordsOf,
} from "./news.ts";
import { countHosts } from "./storage.ts";

declare const self: ServiceWorkerGlobalScope;
/** The page's own files by their address, and what they are together: the build writes both in. */
declare const FILES: readonly string[];
declare const VERSION: string;

const PAGE = "/remote";
const OURS = "ghost-remote-";
const CACHE = OURS + VERSION;
/** The files are the site's own whatever a browser says it takes. */
const ANY: CacheQueryOptions = { ignoreVary: true };

self.addEventListener("install", (event) => {
  event.waitUntil(fetched().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(tidied());
});

/** Keeps this version whole or not at all. */
async function fetched(): Promise<void> {
  try {
    const cache = await caches.open(CACHE);
    await cache.put(PAGE, await page());
    await Promise.all(
      FILES.map(async (path) => {
        // A file under this name is the same in every version.
        const same = path.startsWith("/assets/") ? await caches.match(path, ANY) : undefined;
        const file = same ?? (await fetch(path));
        if (!file.ok) throw new Error(`${path} is not there`);
        await cache.put(path, file);
      }),
    );
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
}

/**
 * The page as it is now, made anew: one that came through the network remembers the way it came,
 * and a browser takes none of those for another opening. While a new site goes out the page can be
 * another version than this worker. That one is refused, and the browser asks again at a later
 * visit.
 */
async function page(): Promise<Response> {
  const answer = await fetch(PAGE, { cache: "no-store" });
  const words = await answer.text();
  const others = (words.match(/\/assets\/[\w./-]+/g) ?? []).some((path) => !FILES.includes(path));
  if (!answer.ok || others) throw new Error("The page is of another version");
  const headers = new Headers(answer.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(words, { headers });
}

/** This version and the one before it, whose files an open page may still ask for. */
async function tidied(): Promise<void> {
  const older = (await caches.keys()).filter((name) => name.startsWith(OURS) && name !== CACHE);
  await Promise.all(older.slice(0, -1).map((name) => caches.delete(name)));
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const { origin, pathname } = new URL(request.url);
  if (request.method !== "GET" || origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (pathname.replace(/\/$/, "") === PAGE) event.respondWith(ours(PAGE, request));
  } else if (FILES.includes(pathname) || pathname.startsWith("/assets/")) {
    event.respondWith(ours(pathname, request));
  }
});

async function ours(path: string, request: Request): Promise<Response> {
  const now = await caches.match(path, { ...ANY, cacheName: CACHE });
  return now ?? (await caches.match(path, ANY)) ?? fetch(request);
}

/** What the browsers' notifications take that the shared types do not know yet. */
interface Shown extends NotificationOptions {
  readonly renotify: boolean;
  readonly timestamp?: number;
}

/** How long the word that something was answered stands. */
const OVER_MS = 5_000;

self.addEventListener("push", (event) => {
  event.waitUntil(arrived(newsOf(event.data?.text() ?? "")));
});

/** Every message shows something: a browser ends the subscription of a page that hides one. */
async function arrived(sent: News | null): Promise<void> {
  if (!sent) {
    await self.registration.showNotification("Ghost", {
      body: "Something changed on your computer.",
      icon: "/icon-192.png",
      badge: "/remote-badge.png",
      tag: "ghost",
    });
    return;
  }
  const tag = tagOf(sent);
  const [standing] = await notifications(self.registration, tag);
  const before = standing ? newsFrom(standing.data) : null;
  // One that was overtaken on its way changes nothing: what stands is said again, without a sound.
  const late = before !== null && before.at > sent.at;
  const news = late ? before : sent;
  const { title, body, quiet } = wordsOf(news, (await countHosts()) > 1);
  const options: Shown = {
    body,
    tag,
    data: news,
    icon: "/icon-192.png",
    badge: "/remote-badge.png",
    ...(news.at ? { timestamp: news.at } : {}),
    renotify: !quiet && !late,
    silent: quiet || late,
  };
  await self.registration.showNotification(title, options);
  await Promise.all([countAsking(self.registration), tell({ ghost: "news", tag })]);
  // Not waited for: a browser looks at what stands when this is through, and would call the message
  // a hidden one.
  if (quiet) setTimeout(() => void gone(tag, news.id), OVER_MS);
}

/** Takes away the word that something was answered, unless there is newer news of that chat. */
async function gone(tag: string, id: string): Promise<void> {
  for (const shown of await notifications(self.registration, tag))
    if (newsFrom(shown.data)?.id === id) shown.close();
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(opened(newsFrom(event.notification.data)));
});

/** A pressed notification shows its chat in the page that is open, or opens one. */
async function opened(news: News | null): Promise<void> {
  if (news) await keep("next", { computer: news.computer, chat: news.chat, at: Date.now() });
  const open = await pages();
  const front =
    open.find((one) => one.focused) ??
    open.find((one) => one.visibilityState === "visible") ??
    open[0];
  front?.postMessage({ ghost: "next" } satisfies Told);
  const shown = await front?.focus().catch(() => null);
  if (!shown) await self.clients.openWindow(PAGE);
  await countAsking(self.registration);
}

self.addEventListener("notificationclose", (event) => {
  event.waitUntil(countAsking(self.registration));
});

/** The remote pages that are open, also those from before this worker. */
async function pages(): Promise<readonly WindowClient[]> {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.filter(({ url }) => new URL(url).pathname.replace(/\/$/, "") === PAGE);
}

async function tell(told: Told): Promise<void> {
  for (const page of await pages()) page.postMessage(told);
}
