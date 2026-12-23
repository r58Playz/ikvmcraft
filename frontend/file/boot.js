// What a server does for the app, for a page that is opened as a file. Chromium lets a file:// page run classic scripts beside it and nothing
// else: no fetch, no import, no worker from a file. So pack.mjs puts all of the app's files into such scripts (or into the page itself),
// and this answers fetch(), import and new Worker() out of them. The app goes on using URLs, those it would have if the page's directory
// were served; pack.mjs has made every import() of its modules a fileApp.import(), and every import.meta.url the module's own address.
//
// In a worker the same function does the same, with the page to ask for the bytes: nothing the page made is loadable there, not even a blob.
//
// `init` is pack.mjs's { files: path -> { at, packed, size, imports }, part, parts } in the page, and what Worker() below sent in a worker.
function fileAppBoot(init, sources) {
	const G = globalThis, inPage = typeof document !== "undefined";
	const base = init.base ?? new URL(".", location.href).href;
	const { files } = init;
	const nativeFetch = G.fetch.bind(G), NativeWorker = G.Worker;

	// the path that a URL would have in `files`, or null if it is not a file's: those are all ours, the browser would read none
	function resolve(url, from = base) {
		let u;
		try { u = new URL(url, from); } catch { return null; }
		if (u.protocol !== "file:") return null;
		const path = decodeURIComponent(u.pathname), root = decodeURIComponent(new URL(base).pathname);
		// "/x" is what it would be on a server
		return (path.startsWith(root) ? path.slice(root.length) : path.replace(/^\/(\w:\/)?/, "")).replace(/\/{2,}/g, "/").replace(/^\//, "");
	}

	// ---- bytes
	let read;
	if (inPage) {
		// The files are one after the other in `parts` pieces of init.part bytes, each in base64. A few decoded ones are kept.
		const waiting = new Map(), kept = new Map(), loading = new Set(), loaded = new Set();
		const load = (n) => new Promise((done, failed) => {
			const inline = document.getElementById("part" + n);
			if (inline) return done(inline.textContent);
			const script = document.createElement("script");
			script.src = `${base}files/${n}.js`;
			script.onerror = () => { waiting.delete(n); failed(new Error(`${script.src} is missing`)); };
			waiting.set(n, (text) => { waiting.delete(n); script.remove(); done(text); });
			document.head.append(script);
		});
		const decode = async (text) => Uint8Array.fromBase64 ? Uint8Array.fromBase64(text) : new Uint8Array(await (await nativeFetch("data:application/octet-stream;base64," + text)).arrayBuffer());
		const part = (n) => {
			const p = kept.get(n) ?? load(n).then(decode);
			kept.delete(n);
			kept.set(n, p);
			if (loading.has(n) || loaded.has(n)) return p;
			loading.add(n);
			p.then(() => { loading.delete(n); loaded.add(n); trim(); }, () => { loading.delete(n); kept.delete(n); });
			return p;
		};
		// the oldest go, but none that is still on its way: asked for again, it would have two scripts and one `waiting`
		const trim = () => { for (const n of kept.keys()) if (loaded.size > 3 && loaded.delete(n)) kept.delete(n); };
		read = async (path) => {
			const { at, packed, size } = files[path], pieces = [];
			const end = at + (packed || size);
			for (let n = Math.floor(at / init.part); n * init.part < end; n++) {
				const from = n * init.part;
				pieces.push((await part(n)).subarray(Math.max(0, at - from), end - from));
			}
			const blob = new Blob(pieces);
			const bytes = new Uint8Array(await (packed ? new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))) : blob).arrayBuffer());
			if (bytes.length !== size) throw new Error(`${path}: ${bytes.length} bytes of ${size}`);
			return bytes;
		};
		G.fileAppPart = (n, text) => waiting.get(n)?.(text);
	} else {
		const asked = new Map();
		let seq = 0;
		init.port.onmessage = ({ data: { id, bytes, error } }) => {
			const [done, failed] = asked.get(id);
			asked.delete(id);
			if (error) failed(new Error(error)); else done(bytes);
		};
		read = (path) => new Promise((done, failed) => { asked.set(++seq, [done, failed]); init.port.postMessage({ id: seq, path }); });
	}
	const serve = (port) => {
		port.onmessage = async ({ data: { id, path } }) => {
			try { const bytes = await read(path); port.postMessage({ id, bytes }, [bytes.buffer]); } catch (e) { port.postMessage({ id, error: String(e) }); }
		};
	};

	// ---- fetch
	const types = { js: "text/javascript", mjs: "text/javascript", css: "text/css", json: "application/json", wasm: "application/wasm", svg: "image/svg+xml" };
	const type = (path) => types[path.slice(path.lastIndexOf(".") + 1)] ?? "application/octet-stream";
	G.fetch = async (input, options) => {
		const url = input instanceof Request ? input.url : String(input), path = resolve(url);
		if (path === null) return nativeFetch(input, options);
		if (!Object.hasOwn(files, path)) return new Response(null, { status: 404 });
		const headers = { "content-type": type(path), "content-length": String(files[path].size) };
		const head = (options?.method ?? (input instanceof Request ? input.method : "GET")) === "HEAD";
		return new Response(head ? null : await read(path), { headers });
	};

	// ---- modules: a blob each, made after those it imports, whose addresses go into it
	const modules = new Map();
	const module = (path) => {
		if (!modules.has(path)) modules.set(path, (async () => {
			if (!Object.hasOwn(files, path)) throw new TypeError(`Failed to fetch dynamically imported module: ${base}${path}`);
			let code = new TextDecoder().decode(await read(path));
			for (const other of files[path].imports ?? []) code = code.replaceAll(`"fileapp:${other}"`, JSON.stringify(await module(other)));
			return URL.createObjectURL(new Blob([code, `\n//# sourceURL=${base}${path}\n`], { type: "text/javascript" }));
		})());
		return modules.get(path);
	};
	const app = G.fileApp = {
		base,
		url: (path) => base + path,
		async import(url, from) {
			const path = resolve(url, from && base + from);
			return import(path === null ? url : await module(path));
		},
	};

	// ---- workers
	const store = inPage ? null : init.store;
	let client = null;
	const files_ = () => client ??= sources.client(inPage ? new NativeWorker(script(`(${sources.worker})()`), { name: "files" }) : store);
	const script = (code) => URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
	let own = null;
	G.Worker = class Worker extends NativeWorker {
		constructor(url, options = {}) {
			const path = resolve(url);
			if (path === null || String(url).startsWith("blob:")) { super(url, options); return; }
			const { worker, client: c } = sources;
			super(own ??= script(`const sources = { worker: ${worker}, client: ${c} };\n${fileAppBoot}\n(${fileAppWorker})(fileAppBoot, sources);`), { name: options.name });
			const { port1, port2 } = new MessageChannel();
			serve(port1);
			const port = files_().port();
			super.postMessage({ base, files, entry: path, port: port2, store: port }, [port2, port]);
		}
	};

	// ---- files, where the browser has none for the page: the storage worker of the coop build finds them here too
	Object.defineProperty(G, "fileStore", { configurable: true, get: files_ });
	if (G.navigator.storage) G.navigator.storage.getDirectory = () => files_().root();
	return app;
}

// a worker's first script: what is sent to it before its own is there waits, as a browser would have it
function fileAppWorker(boot, sources) {
	const held = [];
	const hold = (e) => { e.stopImmediatePropagation(); held.push(e); };
	globalThis.addEventListener("message", ({ data }) => {
		globalThis.addEventListener("message", hold);
		boot(data, sources).import(data.base + data.entry).then(() => {
			globalThis.removeEventListener("message", hold);
			for (const e of held) globalThis.dispatchEvent(new MessageEvent("message", { data: e.data, ports: [...e.ports] }));
		}, (e) => setTimeout(() => { throw e; }));
	}, { once: true });
}

// the page's
async function fileAppStart(init, sources, entry) {
	const app = document.getElementById("app");
	try {
		if (!globalThis.WebAssembly?.Suspending) throw new Error("this browser has no WebAssembly JSPI (Chromium 137 or later has)");
		if (!navigator.gpu) throw new Error("this browser has no WebGPU");
		const { import: load } = fileAppBoot(init, sources);
		await navigator.storage.getDirectory();
		await load(entry);
	} catch (e) {
		console.error(e);
		app.textContent = `ikvmcraft cannot start: ${e.message}`;
	}
}
