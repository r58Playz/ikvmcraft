// The code V8 compiled of the main module, kept from one start to the next.
//
// Chromium keeps it for a module that came as one file, from the network or, under its own URL, out of Cache Storage by way of a service
// worker. Ours comes in parts, for Cloudflare Pages (split-resources.py). So once the game runs, a worker asks for it whole, which
// codecache-sw.js puts together, and stores it: a response the service worker made has the URL that was asked for, and one the page made
// has none, for which Chromium keeps no code (blink's CachedMetadataSender::Create, HasMatchingServiceWorkerUrl).
//
// What came out of Cache Storage has its code written once, soon after the first new function is optimized
// (ServiceWorkerCachedMetadataSender gives its writer away), which is early in a start. Hence the worker opens the module once more
// when most of it has been: V8 has it already, and writes all of its code for the new response. It does so when no function of the
// module was optimized for 2 s, or with 1 MB of new code (CompilationStateImpl::TriggerOutstandingCallbacks): on a slow machine that
// can take minutes, and the worker has to be there.
//
// Costs what the module and its code take on disk, 150 MB or so. ?codecache=0 goes without.
import { fetchResource } from "./resources.js";

const STORE = "dotnet-native"; // Cache Storage, as in codecache-sw.js
const OPENED = "ikvmcraft-main-code"; // localStorage: the module, and the starts that had its code written
const STARTS = 2; // what the second adds is little, and there is no more after that
const AFTER_MS = [0, 180_000]; // the title screen's, and a world's
const WRITTEN_MS = 600_000; // when to give up on that
const CODE = 4 << 20; // less than this is what a start wrote early

const on = new URLSearchParams(location.search).get("codecache") !== "0" && "serviceWorker" in navigator && "caches" in globalThis;
let main = "";

/** Where the main module is from. */
export const mainUrl = () => main;

/** The main module, with its code if a start before this one left it. */
export async function fetchMain(uri: string): Promise<Response> {
	main = new URL(uri, location.href).href;
	try {
		if (on && navigator.serviceWorker.controller && (await (await caches.open(STORE)).match(main))) {
			const whole = await fetch(main);
			if (whole.ok && whole.headers.get("Content-Type") === "application/wasm") return whole;
		}
	} catch (e) {
		console.warn("[maincode] the stored module cannot be read", e);
	}
	const joined = await fetchResource(uri, { credentials: "same-origin" });
	return joined.ok ? new Response(joined.body, { headers: { "Content-Type": "application/wasm" } }) : joined;
}

/** What each kind of storage holds. Chromium alone says so, and it alone keeps the code. */
const usage = async () => ((await navigator.storage.estimate()) as any).usageDetails as { caches?: number } | undefined;

/** What Cache Storage holds: the module and its code. */
const stored = async () => (await usage())?.caches ?? 0;

/** Has the code written; returns its size. */
async function writeCode(): Promise<number> {
	const worker = new Worker(new URL("./maincode-worker.ts", import.meta.url), { type: "module" });
	try {
		const size = await new Promise<number>((done, fail) => {
			worker.onmessage = ({ data }) => (typeof data === "number" ? done(data) : fail(data));
			worker.onerror = (e) => fail(e.message || "the worker failed");
			worker.postMessage(main);
		});
		const before = await stored();
		for (let waited = 0; waited < WRITTEN_MS; waited += 5000) {
			await new Promise((done) => setTimeout(done, 5000));
			const now = await stored();
			if (now !== before && now - size > CODE) return now - size;
		}
		throw "the browser did not write it";
	} finally {
		worker.terminate();
	}
}

/** The game runs: keep the code compiled so far, and once more when it has been played. */
export async function keepMain() {
	if (!on || !main) return;
	try {
		if (!(await usage())) return;
		const known = JSON.parse(localStorage.getItem(OPENED) ?? "{}");
		// the browser may have thrown the module away, but not this
		const starts = known.main === main && (await (await caches.open(STORE)).match(main)) ? known.starts : 0;
		if (starts >= STARTS) return;
		await navigator.serviceWorker.register("/codecache-sw.js", { type: "module" });
		await navigator.serviceWorker.ready;
		for (const ms of AFTER_MS) {
			await new Promise((done) => setTimeout(done, ms));
			const size = await writeCode();
			localStorage.setItem(OPENED, JSON.stringify({ main, starts: starts + 1 }));
			console.info(`[maincode] ${(size / 1e6).toFixed(1)} MB of the main module's code are kept (start ${starts + 1}, after ${ms / 1000} s)`);
		}
	} catch (e) {
		console.warn("[maincode] no code was written", e);
	}
}
