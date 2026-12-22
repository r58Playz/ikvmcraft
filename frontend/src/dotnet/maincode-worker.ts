// Stores the main module whole and opens it, for maincode.ts; a worker, as this reads some 100 MB while the game draws.
const STORE = "dotnet-native";

self.onmessage = async ({ data: main }: MessageEvent<string>) => {
	try {
		const cache = await caches.open(STORE);
		if (!(await cache.match(main))) {
			const whole = await fetch(main); // codecache-sw.js; without it the server knows no such file
			if (!whole.ok || whole.headers.get("Content-Type") !== "application/wasm") throw new Error("the service worker did not answer");
			await cache.put(main, whole);
			// the name has a hash of the content: others are of older builds
			for (const request of await cache.keys()) if (request.url !== main) await cache.delete(request);
		}
		const size = (await (await cache.match(main))!.blob()).size;
		await WebAssembly.compileStreaming(fetch(main));
		self.postMessage(size);
	} catch (e) {
		self.postMessage(String(e));
	}
};
