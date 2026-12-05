// Response-header shim for static hosts, including GitHub Pages.
// No CacheStorage, offline copies, game files or credentials are stored here.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
	const request = event.request;
	// Chromium can generate this invalid combination for developer-tool requests.
	if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
	event.respondWith((async () => {
		const response = await fetch(request);
		if (response.status === 0 || response.type === "opaque" || response.type === "opaqueredirect") return response;
		const headers = new Headers(response.headers);
		headers.set("Cross-Origin-Opener-Policy", "same-origin");
		headers.set("Cross-Origin-Embedder-Policy", "require-corp");
		if (new URL(request.url).origin === self.location.origin) headers.set("Cross-Origin-Resource-Policy", "same-origin");
		return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
	})());
});
