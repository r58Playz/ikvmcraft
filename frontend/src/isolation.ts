export type IsolationState = "ready" | "reloading" | "unavailable";
const reloadKey = "tcmcraft-isolation-reload";

/** GitHub Pages cannot set COOP/COEP using a _headers file. A same-origin
 * service worker adds them to responses instead; it never caches game data. */
export async function ensureCrossOriginIsolation(): Promise<IsolationState> {
	if (globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== "undefined") {
		try { sessionStorage.removeItem(reloadKey); } catch { /* Storage may be disabled; no reload is needed. */ }
		return "ready";
	}
	if (!globalThis.isSecureContext || !("serviceWorker" in navigator)) return "unavailable";
	try {
		const workerUrl = new URL("./coi-serviceworker.js", location.href);
		await navigator.serviceWorker.register(workerUrl, { scope: new URL("./", workerUrl).pathname });
		if (!navigator.serviceWorker.controller) {
			await new Promise<void>((resolve, reject) => {
				const changed = () => {
					if (navigator.serviceWorker.controller) { cleanup(); resolve(); }
				};
				const timeout = setTimeout(() => { cleanup(); reject(new Error("Service worker activation timed out.")); }, 10000);
				const cleanup = () => { clearTimeout(timeout); navigator.serviceWorker.removeEventListener("controllerchange", changed); };
				navigator.serviceWorker.addEventListener("controllerchange", changed);
				changed();
			});
		}
		// A failed policy or an unsupported browser must not cause a reload loop.
		if (sessionStorage.getItem(reloadKey)) return "unavailable";
		sessionStorage.setItem(reloadKey, "1");
		location.reload();
		return "reloading";
	} catch (error) {
		console.warn("Could not enable game isolation", error);
		return "unavailable";
	}
}

export function retryIsolation(): void {
	sessionStorage.removeItem(reloadKey);
	location.reload();
}
