// Serves the main wasm module from Cache Storage. Chromium keeps V8's compiled code only for a response that came straight
// from the network with a stable response time, or that a service worker took from Cache Storage under the same URL: the
// page's own cache.match() or a rebuilt Response never gets one (findings 2026-12-21, addendum 5).
const NAME = "dotnet-native";
const isMain = (url) => /\/_framework\/dotnet\.native\.[^/]*\.wasm$/.test(new URL(url).pathname);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
	if (!isMain(e.request.url)) return;
	e.respondWith(
		(async () => {
			const cache = await caches.open(NAME);
			const hit = await cache.match(e.request.url);
			if (hit) return hit;
			const r = await fetch(e.request.url, { credentials: "same-origin" });
			if (!r.ok) return r;
			for (const k of await cache.keys()) await cache.delete(k); // the name has a content hash: older ones are dead
			await cache.put(e.request.url, r);
			return cache.match(e.request.url);
		})()
	);
});
