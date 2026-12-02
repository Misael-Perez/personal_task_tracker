// =============================================================
// Service worker - makes the app work offline.
//
// A service worker is a script the browser runs in the background,
// separate from the page. It sits between the app and the network
// and can answer requests from a local cache instead.
//
// Strategy: "stale-while-revalidate"
//   1. Answer instantly from the cache (works with no internet).
//   2. In the background, if online, fetch a fresh copy and update
//      the cache, so the NEXT launch gets your latest code.
//
// Note: your tasks are NOT stored here. They live in localStorage.
// This only caches the app's files.
// =============================================================

// Bump this when you change the list of files below.
const CACHE = "tasks-v1";

// The "app shell": every file the app needs to start.
const FILES = [
  "./",
  "./index.html",
  "./style.css",
  "./app.js",
  "./manifest.json",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

// install: runs once when a new service worker is first seen.
// Download and cache every file up front.
self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(FILES))
      .then(() => self.skipWaiting()) // activate right away
  );
});

// activate: delete caches from older versions (e.g. "tasks-v0").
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

  // Only handle simple GET requests to our own site.
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    caches.open(CACHE).then(async cache => {
      // ignoreSearch: "index.html?x=1" still matches "index.html"
      const cached = await cache.match(req, { ignoreSearch: true });

      // Start a network fetch to refresh the cache (fails quietly offline).
      const network = fetch(req)
        .then(res => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);

      // Serve the cached copy immediately if there is one; otherwise wait for
      // the network. If both fail, fall back to the cached home page.
      return cached || (await network) || cache.match("./index.html");
    })
  );
});
