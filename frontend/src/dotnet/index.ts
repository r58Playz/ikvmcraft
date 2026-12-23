import { createState } from "dreamland/core";
import type { ModuleAPI, MonoConfig, RuntimeAPI } from "../dotnetdefs";
import { wispUrl } from "../net";
// wisp-js's self-contained client, which the network pthread imports (loader/wasmfs-wisp-transport.js); the package
// exports only its sources, so name the file
import wispClientUrl from "../../node_modules/@mercuryworkshop/wisp-js/dist/wisp-client.mjs?url";
import { opfsInvalidate } from "../opfs";
import { fetchResource } from "./resources.js";
import { installIdleWorkerTrim } from "./idleworkers";
import { active as gameActive, ended, refusedImages, started as gameStarted, trustedStarts } from "./classimages";
import { fetchMain, keepMain } from "./maincode";
import { crashed } from "./names";
import { codeFor, compileUnit, listCode } from "./code";
import { environment, jitVariable, runtimeOptions, wasmJit } from "./settings";

const wasm: ModuleAPI = await eval(`import("/_framework/dotnet.js")`);
const benchJar = (new URLSearchParams(location.search).get("jar") ?? "bench.jar").replace(/[^\w.-]/g, "");
const dotnet = wasm.dotnet;
let runtime: RuntimeAPI;
let config: MonoConfig;
let exports: any;

export interface MinecraftAuthInfo {
	playerName: string;
	uuid: string;
	accessToken: string;
	userType: string;
}

export let dotnetState = createState({
	wasmMemory: 0,
	gcMemory: 0,
	gcHeapMemory: 0,
	nativeMemory: 0,
	heapMemory: 0,
	fps: 0,
	fpsAvg: 0,
});

export function getDlls(): (readonly [string, string])[] {
	const config = (wasm.dotnet as any).instance.config;
	const resources = [
		...(config.resources?.coreAssembly || []),
		...(config.resources?.assembly || []),
	];
	// webcil assemblies are .wasm files; /dlls keeps the .dll names Java code sources use (loader/ClassLoader.cs)
	return resources.map((x) => [x.name, x.virtualPath.replace(/\.wasm$/, ".dll")] as const);
}

/*
 * Copy a file into the root of OPFS, which WASMFS mounts at /libsdl (see loader/Emscripten.c). Used to
 * provision bench.jar for the jbox2d benchmark so it does not have to be dropped in by hand through the
 * fs explorer -- a stale hand-uploaded jar silently benchmarks the previous build's code.
 *
 * Done as a plain browser API call before the runtime starts, so it is independent of when emscripten
 * gets around to mounting OPFS. Re-fetches whenever the size differs, which is enough to catch a
 * rebuilt jar without hashing it on every boot.
 */
export async function provisionOpfsFile(
	name: string,
	url: string
): Promise<void> {
	const root = await navigator.storage.getDirectory();

	const res = await fetch(url, { cache: "no-store" });
	if (!res.ok) {
		console.warn(`[opfs] ${url} -> ${res.status}, leaving OPFS ${name} alone`);
		return;
	}
	const bytes = new Uint8Array(await res.arrayBuffer());

	try {
		const existing = await (await root.getFileHandle(name)).getFile();
		if (existing.size === bytes.byteLength) {
			console.debug(
				`[opfs] ${name} already current (${bytes.byteLength} bytes)`
			);
			return;
		}
		console.debug(
			`[opfs] ${name} stale (${existing.size} -> ${bytes.byteLength} bytes), replacing`
		);
	} catch {
		console.debug(`[opfs] ${name} missing, writing ${bytes.byteLength} bytes`);
	}

	const writable = await (
		await root.getFileHandle(name, { create: true })
	).createWritable();
	opfsInvalidate();
	try {
		await writable.write(bytes);
	} finally {
		await writable.close();
	}
	console.debug(`[opfs] wrote ${name} (${bytes.byteLength} bytes)`);
}

/*
 * Query-param overrides, applied on top of the in-source defaults so a URL always wins. Three forms:
 *
 *   ?wj.overrides={"vcall_ways":1}         JSON blob of short wasm_jit knob names
 *   ?wj.vcall_ways=1                       one short knob per param -> MONO_WASM_JIT_VCALL_WAYS
 *   ?wj.MONO_GC_PARAMS=nursery-size=4m     a name already carrying an env prefix (MONO_ IKVM_ DOTNET_ WINK_ GEX_ MESA_
 *                                          GALLIUM_ NIR_ GLFW_ SDL_) passes through as-is
 *   ?ro.jiterpreter-aot-table-size=3072    replaces the matching --<name>=<value> runtime option
 *   ?ro.no-jiterpreter-traces-enabled      valueless -> appends the bare --<name> flag
 *
 * All three exist because the experiment scripts under scratchpad/mcsr build the ?wj.<ENVVAR>= form
 * (gcstress.sh, verifyfix.sh, raiseshard.sh, raiseir.sh) while newer callers build ?wj.overrides=.
 * Dropping the per-knob form did not fail loudly -- mono ignores env vars it does not know and the
 * page ignored params it did not parse, so every arm of every matrix silently ran the SAME config.
 *
 * That is why each applied override prints a line: it is the only evidence an arm actually differed.
 * Note the line proves the *page* applied it, not that the runtime understood it -- a knob the build
 * predates is still silently ignored. See HARNESS-NOTES.md.
 */
function queryOverrides(prefix: string): [string, string][] {
	const out: [string, string][] = [];
	for (const [key, val] of new URLSearchParams(location.search)) {
		if (!key.startsWith(prefix) || key === "wj.overrides") continue;
		out.push([key.slice(prefix.length), val]);
	}
	return out;
}

function applyRuntimeOptionOverrides(options: string[]) {
	for (const [opt, val] of queryOverrides("ro.")) {
		const flag = val === "" ? `--${opt}` : `--${opt}=${val}`;
		const at = options.findIndex(
			(o) => o === `--${opt}` || o.startsWith(`--${opt}=`)
		);
		if (at >= 0) options[at] = flag;
		else options.push(flag);
		console.log(`[harness] runtime option: ${flag}`);
	}
}

// Frames presented so far: SDL3's counter (GL swaps and Vulkan presents alike), or emscripten-glfw's on a build that
// still links it.
export function presentedFrames(Module: any): number {
	if (typeof Module?._SDL_Emscripten_GetFrameCount === "function") return Module._SDL_Emscripten_GetFrameCount() >>> 0;
	if (typeof Module?._emscripten_glfw3_get_frame_count === "function") return Module._emscripten_glfw3_get_frame_count();
	return 0;
}

let started: Promise<void> | undefined;

/**
 * Starts .NET and IKVM, once: the launcher calls this as soon as Play is possible, so that they start while the player is
 * still on the launcher, and Play waits for the same start. After a failure the next call tries again.
 */
export function initDotnet(): Promise<void> {
	return (started ??= startDotnet().catch((error) => {
		started = undefined;
		throw error;
	}));
}

/** The canvas the game draws to, which only exists once the game's page does. */
export function attachCanvas(canvas: HTMLCanvasElement) {
	const wasm = (globalThis as any).wasm;
	wasm.Module.canvas = canvas;
	wasm.canvas = canvas;
}

async function startDotnet() {
	// bench.jar is on the IKVM classpath at PreInit below, so it has to be in OPFS before that. `?bench&jar=<file>` runs
	// another jar from public/ the same way (e.g. a test jar).
	await provisionOpfsFile(benchJar, `/${benchJar}`);

	console.time("dotnet ");
	//(globalThis as any).GLFW3_DEBUG = true;

	const options = [...runtimeOptions];

	applyRuntimeOptionOverrides(options);

	// run wink on main thread
	const winkGlMain =
		(new URLSearchParams(location.search).get("wj.WINK_GL_MAIN") ?? "1") !==
		"0";
	(window as any).WINK_GL_MAIN = winkGlMain;

	listCode();
	let builder = dotnet
		.withConfig({ pthreadPoolInitialSize: 16 })
		.withModuleConfig({
			// ?wj.DOTNET_SKIP_DLLS=<name>[,<name>...] (names without extension): leave those assemblies out of the boot
			// manifest, so they are neither fetched nor compiled nor held. An instrument: the 1.16.1 library bundles
			// (ikvmc_fastutil-8.2.1, netty, guava, log4j, gson) never get an image on 26.x, which loads newer versions from
			// its own jars (findings R528 addendum 3, 2026-12-21). Not ikvmc_asm-9.9: the loader's own transformers use it at
			// PreInit. Naming a bundle the version activates makes its classes fail to load.
			async onConfigLoaded(config: any) {
				const env = config.environmentVariables;
				if (!(CODE_FILE in env)) {
					const file = await codeFor(config.resources.wasmNative[0].name, env.IKVM_GAME_IMAGE);
					if (file) compileUnit((env[CODE_FILE] = file));
				}

				const skip = new Set(
					(new URLSearchParams(location.search).get("wj.DOTNET_SKIP_DLLS") ?? "").split(",").filter(Boolean)
				);
				if (!skip.size) return;
				// .NET 11 lists every assembly loaded at startup under coreAssembly (the bundles too), the rest under assembly
				let skipped = 0;
				for (const key of ["coreAssembly", "assembly"]) {
					const list = config.resources?.[key];
					if (!Array.isArray(list)) continue;
					const kept = list.filter(
						(a: any) => !skip.has(String(a.virtualPath ?? a.name).replace(/\.(wasm|dll)$/, ""))
					);
					skipped += list.length - kept.length;
					config.resources[key] = kept;
				}
				console.log(`[harness] skipped ${skipped} of ${skip.size} named assemblies`);
			},
			onRuntimeInitialized(Module: any) {
				(globalThis as any).wasm = { Module, FS: Module.FS };
			},
		})
		.withResourceLoader((type: string, _name: string, defaultUri: string) => {
			if (type !== "dotnetwasm" && type !== "assembly") return null;
			return type === "dotnetwasm" ? fetchMain(defaultUri) : fetchResource(defaultUri, { credentials: "same-origin" });
		})
		// the transport behind Java's sockets (emsdk.12's WasmFS sockets, loader/wasmfs-wisp-transport.js)
		.withEnvironmentVariable("IKVM_WISP_URL", wispUrl())
		.withEnvironmentVariable("IKVM_WISP_CLIENT_URL", new URL(wispClientUrl, location.href).href)
		.withEnvironmentVariable("WINK_GL_MAIN", winkGlMain ? "1" : "0")
		.withEnvironmentVariable("IKVM_CLASS_IMAGES_REFUSED", refusedImages())
		.withEnvironmentVariable("IKVM_CLASS_IMAGES_TRUSTED", trustedStarts())

		.withEnvironmentVariable("DOTNET_PROCESSOR_COUNT", String(Math.min(navigator.hardwareConcurrency || 4, 4)))
		// A second thread prepares the last start's methods (loader/PreparedMethods.cs). Off with 4 cores or fewer: on the N6000 (4 cores, 6 W) a start
		// is bound by energy, and the thread costs 2-3% more of it for no gain (2026-12-22; -1.0 to -1.5 s on 4 P-cores of an i7-1360P)
		.withEnvironmentVariable("IKVM_PREPARE_METHODS", (navigator.hardwareConcurrency || 4) > 4 ? "1" : "0")
		.withRuntimeOptions(options);

	for (const [name, value] of Object.entries(environment)) builder.withEnvironmentVariable(name, value);

	let wasm_jit: Record<string, number | string> = { ...wasmJit };

	let overrides = JSON.parse(
		new URLSearchParams(location.search).get("wj.overrides") || "{}"
	);

	// ?wj.<NAME>=<value>. A name that already carries an env prefix is passed straight through (so
	// MONO_GC_PARAMS / IKVM_* are reachable too, mesa-wink's GEX_WGPU_* / MESA_* switches, and the GLFW port's
	// GLFW_* (GLFW_NOW_CACHE) and SDL's SDL_* hints, which read the same C environment); anything else is a short wasm_jit knob.
	const passthroughEnv: [string, string][] = [];
	for (const [name, val] of queryOverrides("wj.")) {
		if (/^(MONO|IKVM|DOTNET|WINK|GEX|MESA|GALLIUM|NIR|GLFW|SDL)_/i.test(name))
			passthroughEnv.push([name.toUpperCase(), val]);
		else overrides[name.toLowerCase()] = val;
	}

	const overridden = new Set(
		Object.keys(overrides).map((k) => k.toLowerCase())
	);
	wasm_jit = Object.assign(wasm_jit, overrides);

	for (let [opt, val] of Object.entries(wasm_jit)) {
		if (val == null) continue;
		const name = jitVariable(opt);
		builder.withEnvironmentVariable(name, `${val}`);
		if (overridden.has(opt.toLowerCase()))
			console.log(`[harness] env override: ${name}=${val}`);
	}
	for (const [name, val] of passthroughEnv) {
		builder.withEnvironmentVariable(name, val);
		console.log(`[harness] env override: ${name}=${val}`);
	}

	const code = passthroughEnv.find(([name]) => name === CODE_FILE)?.[1]; // empty: none
	if (code) compileUnit(code);
	runtime = await builder.create();

	config = runtime.getConfig();
	exports = await runtime.getAssemblyExports(config.mainAssemblyName!);

	let Module = runtime.Module as any;

	// SDL3 (ikvm-wasm's patch) finds the canvas as #canvas and follows its CSS size through a ResizeObserver, so the page
	// has nothing to do when the window appears (emscripten-glfw needed glfwMakeCanvasResizable after the first frame).
	Module.sdlOnWindowCreated = (id: number, element: Element | null) => {
		console.log(`[ikvmcraft] SDL window ${id} created on ${element ? "#" + element.id : "no element"}`);
	};

	(globalThis as any).wasm = {
		Module,
		FS: Module.FS,
		dotnet,
		runtime,
		config,
		exports,
	};
	(globalThis as any).captureJitSlotBaseline?.();
	{
		// idleworkers.ts: terminate pthread workers left idle in the pool. wj.DOTNET_IDLE_WORKERS=<max kept> (-1 = off),
		// wj.DOTNET_IDLE_WORKER_MS=<idle ms before termination>.
		const q = new URLSearchParams(location.search);
		const maxIdle = Number(q.get("wj.DOTNET_IDLE_WORKERS") ?? 2);
		const idleMs = Number(q.get("wj.DOTNET_IDLE_WORKER_MS") ?? 20000);
		installIdleWorkerTrim(Module.PThread, maxIdle, idleMs);
	}

	console.debug("PreInit...");
	await runtime.runMain();
	const fetchbase = location.origin + location.pathname;
	const sysProps: [string, string][] = [
		["java.awt.headless", "true"],
		["sodium.checks.issue2561", "false"],
		// Netty sizes every event-loop group it is not given a size for at 2 x availableProcessors, and the game's local
		// connection got a thread a channel (3 on 26.4.1). One is enough here: each thread is a whole worker isolate.
		["io.netty.eventLoopThreads", "1"],
	];
	// ?jprop.<name>=<value>: extra Java system properties, e.g. the jbox2d bench's schedule (bench.warmup /
	// bench.batchSteps / bench.batches, read by IkvmBenchmarkStarter; scratchpad/wj/j2d/run.mjs --schedule).
	for (const [k, v] of new URLSearchParams(location.search))
		if (k.startsWith("jprop.")) sysProps.push([k.slice(6), v]);

	await exports.IkvmWasm.PreInit(
		fetchbase,
		[`/libsdl/${benchJar}`],
		getDlls().map((x) => `${x[0]}|${x[1]}`),
		sysProps
	);
	console.debug("dotnet initialized");
	console.timeEnd("dotnet ");
}

const CODE_FILE = "MONO_WASM_JIT_CODE_IMAGE_FILE";

export async function play(version: string, authInfo: MinecraftAuthInfo) {
	let mod = (globalThis as any).wasm.Module;
	// O(1) counters (loader/Emscripten.c): native = malloc in use minus the GC's blocks, gc heap = those blocks
	// (shown after the committed number below), heap = the sbrk break (what hits the 4 GiB; the wasm length grows
	// ahead of it)
	let memory = "";
	setInterval(() => {
		dotnetState.wasmMemory = mod._ikvm_wasm_memory_mb();
		dotnetState.nativeMemory = mod._ikvm_native_used_mb();
		dotnetState.gcHeapMemory = mod._ikvm_gc_heap_mb();
		dotnetState.heapMemory = mod._ikvm_heap_top_mb();
		if (memory !== (memory = `${dotnetState.nativeMemory} ${dotnetState.gcHeapMemory} ${dotnetState.heapMemory}`)) gameActive();
	}, 5000);

	exports.IkvmWasm.WatchMemoryUsage(5000, (live: number) => {
		dotnetState.gcMemory = live;
		return false;
	});

	let framecounts = [];
	let lastframecount = 0;
	let drawing = 0; // seconds with a new frame
	setInterval(() => {
		let framecount = presentedFrames((globalThis as any).wasm.Module);
		dotnetState.fps = framecount - lastframecount;
		framecounts.push(dotnetState.fps);
		if (dotnetState.fps > 0) gameActive();
		if (dotnetState.fps > 0 && ++drawing === 30) {
			gameStarted();
			keepMain();
		}
		lastframecount = framecount;

		if (framecounts.length > 10) framecounts.shift();

		dotnetState.fpsAvg =
			framecounts.reduce((acc, x) => acc + x, 0) / framecounts.length;
	}, 1000);

	if (new URLSearchParams(location.search).has("bench")) {
		console.debug(`Run ${benchJar}...`);
		await exports.IkvmWasm.RunJar(`/libsdl/${benchJar}`);
	} else {
		console.debug("Run...");
		// the loader reports System.exit, which is how Minecraft leaves
		try {
			await exports.IkvmWasm.Run(version, authInfo.playerName, authInfo.uuid, authInfo.accessToken, authInfo.userType);
			ended(0);
		} catch (e) {
			ended(1);
			crashed();
			throw e;
		}
	}
	console.debug("Exited");
}
