// =============================================================
// Service worker - makes the app work offline AND stay up to date.
//
// A service worker is a script the browser runs in the background,
// separate from the page. It sits between the app and the network
// and can answer requests from a local cache instead.
//
// Strategy: "network-first"
//   1. Online: always get the newest file from the site (so updates you
//      push to GitHub show up right away), and save a copy in the cache.
//   2. Offline, or the network is too slow: use the saved copy.
//
// Note: your tasks are NOT stored here. They live in localStorage.
// This only caches the app's files.
// =============================================================

// Bump this when you change the list of files below, or this file's logic.
const CACHE = "tasks-v6";

// How long to wait for the network before falling back to the cache
const NETWORK_TIMEOUT_MS = 3000;

// The "app shell": every file the app needs to start.
const FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./vendor/supabase.js",
  "./sync-core.js",
  "./sync.js",
  "./characters.js",
  "./manifest.json",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./sprites/boy-walk.png",
];

// install: runs once when a new service worker is first seen.
// Download and cache every file up front. cache: "reload" skips the
// browser's own HTTP cache, so we store the real latest versions.
self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(FILES.map(url => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting()) // activate right away
  );
});

// activate: delete caches from older versions (e.g. "tasks-v1").
self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()) // take control of open pages now
  );
});

// fetch: runs for every request the page makes.
self.addEventListener("fetch", event => {
  const req = event.request;

  // Only handle simple GET requests to our own site. Everything else
  // (e.g. the weather API) goes straight to the network.
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(networkFirst(req, event));
});

async function networkFirst(req, event) {
  const cache = await caches.open(CACHE);

  // cache: "no-cache" = ask the site if the file changed instead of
  // trusting the browser's 10-minute HTTP cache (GitHub Pages sets that).
  // We fetch by URL because page-navigation requests can't be copied
  // with new options.
  const network = fetch(req.url, { cache: "no-cache", credentials: "same-origin" })
    .then(res => {
      if (res.ok) {
        const copy = res.clone();
        // keep the worker alive until the cache write finishes
        event.waitUntil(cache.put(req, copy));
      }
      return res;
    });

  // Give the network a few seconds; if it's slow or fails, use the cache.
  const timeout = new Promise(resolve => setTimeout(resolve, NETWORK_TIMEOUT_MS, null));
  const fromNetwork = await Promise.race([network.catch(() => null), timeout]);
  if (fromNetwork) return fromNetwork;

  // ignoreSearch: "index.html?x=1" still matches "index.html"
  const cached = await cache.match(req, { ignoreSearch: true });
  if (cached) return cached;

  // Not cached either: wait for the network after all, or fall back to
  // the cached home page (e.g. for a page we never saved).
  return (await network.catch(() => null)) || cache.match("./index.html");
}
