// The main wasm module as one file: from Cache Storage, or put together from its parts (src/dotnet/maincode.ts, which stores it).
import { fetchResource } from "./_framework/split-resources.js";

const STORE = "dotnet-native";
const isMain = (url) => /\/_framework\/dotnet\.native\.[^/]*\.wasm$/.test(new URL(url).pathname);

self.addEventListener("install", (e) => {
	self.skipWaiting();
	try {
		// everything else goes to the network without starting this worker
		e.addRoutes?.({
			condition: { not: { urlPattern: "/_framework/dotnet.native.*.wasm" } },
			source: "network",
		})?.catch?.(() => {});
	} catch {}
});
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
	if (!isMain(e.request.url)) return;
	e.respondWith(
		(async () => {
			const stored = await (await caches.open(STORE)).match(e.request.url);
			return stored ?? fetchResource(e.request.url, { credentials: "same-origin" });
		})()
	);
});
