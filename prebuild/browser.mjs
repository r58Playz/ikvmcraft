// What of a browser .NET's threaded loader needs, in Node, and the start of each of its workers. The app is served from a directory at http://app/.
//
// .NET refuses Node for a threaded build, and tells it by `process`; so there is none once this has run.
import { Worker as Thread, isMainThread, parentPort, workerData } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP = "http://app/";
const g = globalThis;
const { exit } = process;

const root = isMainThread ? process.argv[2] : workerData.root;
const self = fileURLToPath(import.meta.url);
const types = { wasm: "application/wasm", js: "text/javascript", json: "application/json" };

/** A file of the app's; a large one is in parts (split-resources.py). */
function read(path) {
	const file = join(root, path);
	try {
		return readFileSync(file);
	} catch {}
	const parts = [];
	try {
		for (;;) parts.push(readFileSync(file + parts.length));
	} catch {}
	return parts.length ? Buffer.concat(parts) : undefined;
}

const fetchElsewhere = g.fetch;
g.fetch = async (what, init) => {
	const url = String(what?.url ?? what);
	if (!url.startsWith(APP)) return fetchElsewhere(what, init);
	const path = decodeURIComponent(new URL(url).pathname);
	const data = read(path);
	if (!data) return new Response(null, { status: 404 });
	const headers = { "Content-Type": types[path.split(".").pop()] ?? "application/octet-stream", "Content-Length": String(data.length) };
	return new Response(init?.method === "HEAD" ? null : data, { headers });
};

g.Worker = class extends EventTarget {
	#thread; // .NET has a `thread` of its own on it
	constructor(url, { name } = {}) {
		super();
		this.#thread = new Thread(self, { workerData: { root, url: String(url), name }, stackSizeMb: 8, execArgv: [] });
		const give = (type, more) => {
			const event = Object.assign(new Event(type), more);
			this["on" + type]?.(event);
			this.dispatchEvent(event);
		};
		this.#thread.on("message", (data) => give("message", { data }));
		this.#thread.on("error", (error) => {
			console.error(`${name}:`, error);
			give("error", { error, message: error?.message });
		});
	}
	postMessage(message, transfer) {
		this.#thread.postMessage(message, transfer?.transfer ?? transfer);
	}
	terminate() {
		this.#thread.terminate();
	}
};

// Atomics.waitAsync, by which emscripten's threads are sent work, does not wake an idle event loop of Node's (nodejs/node issue 44409)
setInterval(() => {}, 1);

const events = new EventTarget();
for (const f of ["addEventListener", "removeEventListener", "dispatchEvent"]) g[f] = events[f].bind(events);
g.self = g;
g.location = new URL(APP);
g.crossOriginIsolated = g.isSecureContext = true;
delete g.process;

/** The app's module of this URL. */
const load = (url) => import(url.startsWith(APP) ? pathToFileURL(join(root, new URL(url).pathname)).href : url);

/** Starts the app's runtime as the page does, with the JIT's settings JIT besides (settings.ts), and returns what it exports. */
export async function start(jit = {}) {
	const { environment, jitVariable, runtimeOptions, wasmJit } = await import("../frontend/src/dotnet/settings.ts");
	const { dotnet } = await load(APP + "_framework/dotnet.js");
	let builder = dotnet
		.withConfig({ pthreadPoolInitialSize: 16 })
		.withModuleConfig({ onAbort: () => exit(1) })
		.withResourceLoader((type, name) => (type === "dotnetjs" ? null : `${APP}_framework/${name}`)) // it imports scripts itself, from beside its own
		.withRuntimeOptions(runtimeOptions);
	const variables = Object.fromEntries(Object.entries({ ...wasmJit, ...jit }).map(([name, value]) => [jitVariable(name), String(value)]));
	for (const [name, value] of Object.entries({ ...environment, ...variables })) builder = builder.withEnvironmentVariable(name, value);
	const runtime = await builder.create();
	const { mainAssemblyName, resources } = runtime.getConfig();
	const assemblies = [...resources.coreAssembly, ...resources.assembly].map((x) => x.virtualPath.replace(/\.(wasm|dll)$/, ""));
	return { ...(await runtime.getAssemblyExports(mainAssemblyName)), assemblies };
}
export { APP, exit };

/** Awaits what the app does. A .NET exception's stack cannot be read here, and Node reads it to say what was thrown. */
export async function done(promise) {
	try {
		return await promise;
	} catch (e) {
		console.error("[prebuild] the app threw", e.message);
		exit(1);
	}
}

if (isMainThread) {
	const none = () => null;
	g.window = g;
	g.document = { baseURI: APP, currentScript: null, querySelector: none, getElementById: none, addEventListener: none, removeEventListener: none };
} else {
	g.WorkerGlobalScope = g.DedicatedWorkerGlobalScope = class {};
	g.importScripts = () => {
		throw new Error("importScripts");
	};
	g.name = workerData.name;
	g.postMessage = (message, transfer) => parentPort.postMessage(message, transfer?.transfer ?? transfer);
	g.close = () => exit(0);
	g.addEventListener("message", (event) => g.onmessage?.(event)); // one it sends itself, too
	const give = (data) => g.dispatchEvent(Object.assign(new Event("message"), { data }));
	let held = [];
	parentPort.on("message", (message) => (held ? held.push(message) : give(message)));
	await load(workerData.url);
	const early = held;
	held = null;
	early.forEach(give);
}
