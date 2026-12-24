import { createState } from "dreamland/core";
import type { ModuleAPI, MonoConfig, RuntimeAPI } from "../dotnetdefs";
import { wispUrl } from "../net";
// wisp-js's self-contained client, which the network pthread imports (loader/wasmfs-wisp-transport.js); the package
// exports only its sources, so name the file
import wispClientUrl from "../../node_modules/@mercuryworkshop/wisp-js/dist/wisp-client.mjs?url";
import { opfsInvalidate } from "../opfs";
import { fetchResource } from "./resources.js";
import { gameDirectory } from "../instances";
import { installIdleWorkerTrim } from "./idleworkers";
import { active as gameActive, ended, refusedImages, started as gameStarted, trustedStarts } from "./classimages";
import { fetchMain, keepMain } from "./maincode";
import { crashed } from "./names";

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
	return resources
		.filter((x: any) => !x.resolvedUrl?.includes("/images/"))
		.map((x) => [x.name, x.virtualPath.replace(/\.wasm$/, ".dll")] as const);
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

	let runtimeOptions = [
		// accept smaller traces earlier
		`--jiterpreter-minimum-trace-value=${10}`,
		`--jiterpreter-minimum-trace-hit-count=${1000}`,
		`--jiterpreter-back-branch-boost=${980}`, // make sure this is below trace hit count
		`--jiterpreter-minimum-distance-between-traces=${3}`,
		`--jiterpreter-trace-monitoring-period=${500}`,
		`--jiterpreter-trace-monitoring-max-average-penalty=${75}`,

		// increase jit function limits
		`--jiterpreter-wasm-bytes-limit=${64 * 1024 * 1024}`,
		`--jiterpreter-max-module-size=${64 * 1024 - 1}`,
		`--jiterpreter-table-size=${128 * 1024}`,
		// Sizes the 36 interp-entry tables (jiterpreter-support.ts interp_entry_table_size): 7,424 entries at 4096. Since the
		// lazy entry slots (R506) a 26.4.1 session asks for ~100 of them (2026-12-21, fullest bucket 29), and every entry
		// reserved costs ~16 B of V8 heap in EVERY worker; 65536 reserved 118,784. Overflow is graceful (the C entry).
		`--jiterpreter-aot-table-size=${4 * 1024}`,

		//`--jiterpreter-stats-enabled`,
		//`--jiterpreter-count-bailouts`,
		//`--jiterpreter-estimate-heat`,

		//`--jiterpreter-direct-jit-calls=false`,

		//`--no-jiterpreter-jit-call-enabled`,
		//`--no-jiterpreter-interp-entry-enabled`,

		//`--no-jiterpreter-traces-enabled`,
	];

	applyRuntimeOptionOverrides(runtimeOptions);

	// run wink on main thread
	const winkGlMain =
		(new URLSearchParams(location.search).get("wj.WINK_GL_MAIN") ?? "1") !==
		"0";
	(window as any).WINK_GL_MAIN = winkGlMain;

	const loaderImages = await gameImageModules();

	let builder = dotnet
		.withConfig({ pthreadPoolInitialSize: 16 })
		.withModuleConfig({
			// ?wj.DOTNET_SKIP_DLLS=<name>[,<name>...] (names without extension): leave those assemblies out of the boot
			// manifest, so they are neither fetched nor compiled nor held. An instrument: the 1.16.1 library bundles
			// (ikvmc_fastutil-8.2.1, netty, guava, log4j, gson) never get an image on 26.x, which loads newer versions from
			// its own jars (findings R528 addendum 3, 2026-12-21). Not ikvmc_asm-9.9: the loader's own transformers use it at
			// PreInit. Naming a bundle the version activates makes its classes fail to load.
			onConfigLoaded(config: any) {
				config.resources.assembly = [...(config.resources.assembly ?? []), ...loaderImages];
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
		.withEnvironmentVariable("GEX_WGSL_CACHE", "0")
		.withEnvironmentVariable("MONO_SLEEP_ABORT_LIMIT", "20000")
		.withEnvironmentVariable(
			"MONO_GC_PARAMS",
			// major=marksweep-conc (one concurrent-mark worker thread, not mono_cpu_limit of them): fewer pthreads, each a
			// whole worker isolate; no GC cost measured (2026-12-21, in game 0.9-1.0% stopped either way, n=2 a side)
			"nursery-size=128m,tlab-size=64k,max-heap-size=3000m,default-allowance-ratio=2.0,major=marksweep-conc,minor=simple-par"
		)
		// hex: 512 KB of C stack for a thread that asked for no size (Mono's own default is 1 MB). It is committed memory
		// here, and a modpack keeps 70 threads. The interpreter's stack, 1 MB a thread, is what recursion runs out of first:
		// there reflection, the C stack's heaviest user, has taken 300 KB of this one; the busiest of GTNH's threads 99 KB
		.withEnvironmentVariable("DOTNET_Thread_DefaultStackSize", "80000")
		//.withEnvironmentVariable("MONO_GC_DEBUG", "binary-protocol=/gcproto:64m")
		//.withEnvironmentVariable("MONO_GC_DEBUG", "print-pinning,print-gchandles")

		//.withEnvironmentVariable("IKVM_TRACE_LOADCLASS", "1")
		//.withEnvironmentVariable("IKVM_TRACE_DEFINE", "1")
		//.withEnvironmentVariable("IKVM_TRACE_VERIFYLOADS", "1")
		//.withEnvironmentVariable("IKVM_VERIFY_LOADS", "shadow")
		//.withEnvironmentVariable("IKVM_TRACE_RESOLUTION_ERRORS", "1")
		.withEnvironmentVariable("IKVM_LAZY_CLASS_LOADING", "1")
		.withEnvironmentVariable("IKVM_LAZY_INPLACE", "1")
		.withEnvironmentVariable("IKVM_LAZY_SIG", "1")
		.withEnvironmentVariable("IKVM_CLASS_IMAGES_REFUSED", refusedImages())
		.withEnvironmentVariable("IKVM_CLASS_IMAGES_TRUSTED", trustedStarts())

		.withEnvironmentVariable("DOTNET_PROCESSOR_COUNT", String(Math.min(navigator.hardwareConcurrency || 4, 4)))
		// A second thread prepares the last start's methods (loader/PreparedMethods.cs). Off with 4 cores or fewer: on the N6000 (4 cores, 6 W) a start
		// is bound by energy, and the thread costs 2-3% more of it for no gain (2026-12-22; -1.0 to -1.5 s on 4 P-cores of an i7-1360P)
		.withEnvironmentVariable("IKVM_PREPARE_METHODS", (navigator.hardwareConcurrency || 4) > 4 ? "1" : "0")
		.withEnvironmentVariable("MONO_LOG_LEVEL", "debug")
		.withEnvironmentVariable("MONO_LOG_MASK", "gc")
		//.withEnvironmentVariable("MONO_LOG_MASK", "aot")

		//.withEnvironmentVariable("IKVM_FROMCLASS_TRACE", "1")
		//.withEnvironmentVariable("IKVM_UNSAFE_OFFSET_TRACE", "1")
		.withRuntimeOptions(runtimeOptions);

	let wasm_jit = {
		raise_nogc: 1,

		/* Diagnostics. All default 0 in the runtime too; listed so a harness can flip them by name
		 * without having to know the env-var spelling. */
		stats: 0,
		verbose: 0,
		entrycensus: 0,
		profile_fast: 0,
		arity: 0,
		storeguard: 0,
		// objguard additionally gates the interp-boundary type-confusion diagnostics (WASM_JIT_BADREF_ARG
		// and mono_interp_isinst's probe) AND the caller-attribution store they read -- so turning it on
		// adds a `local.get; i32.const; i32.store` to every residual and delegate site in every module.
		// A debugging knob, not a measurement one; keep it 0 in any arm.
		objguard: 0,
		missedref: 0,
		refverify: 0,
	};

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
		const name = `MONO_WASM_JIT_${opt.toUpperCase()}`;
		builder.withEnvironmentVariable(name, `${val}`);
		if (overridden.has(opt.toLowerCase()))
			console.log(`[harness] env override: ${name}=${val}`);
	}
	for (const [name, val] of passthroughEnv) {
		builder.withEnvironmentVariable(name, val);
		console.log(`[harness] env override: ${name}=${val}`);
	}

	codeUnit(passthroughEnv.find(([n]) => n === "MONO_WASM_JIT_CODE_IMAGE_FILE")?.[1]);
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
		sysProps,
		`/libsdl/${gameDirectory()}`
	);
	console.debug("dotnet initialized");
	console.timeEnd("dotnet ");
}

/** The class images (IKVM_GAME_IMAGE, build-loader-image.py) that the runtime reads on demand like the app's own assemblies, to be listed with those. */
async function gameImageModules(): Promise<{ name: string; virtualPath: string; resolvedUrl: string }[]> {
	const wanted = (new URLSearchParams(location.search).get("wj.IKVM_GAME_IMAGE") ?? "").split(",").filter(Boolean);
	if (!wanted.length || new URLSearchParams(location.search).get("wj.IKVM_CLASS_IMAGES") === "0") return [];
	try {
		const index: { file: string; module?: string }[] = await (await fetch("/images/index.json")).json();
		return index
			.filter((x) => x.module && wanted.includes(x.file))
			.map((x) => ({ name: x.module!, virtualPath: x.file, resolvedUrl: new URL(`/images/${x.module}`, location.href).href }));
	} catch (e) {
		console.warn("[ClassImages] no index:", e);
		return [];
	}
}

/** Code compiled in an earlier start, as one module whose bytes never change (dotnet-runtime-jit's wjharness/codeunit): FILE,
 * which the runtime reads, says what is in it. The runtime takes the module from here and gives it to every worker. The browser
 * keeps the optimized code of a module on disk only if it was compiled straight from a response that it can keep, under the same URL. */
function codeUnit(file: string | undefined) {
	const name = file?.match(/([^/]+\.[0-9a-f]{12})\.bin$/)?.[1];
	if (!name) return;
	const page = globalThis as any;
	const t = performance.now();
	page.__monoCodeUnit = WebAssembly.compileStreaming(fetch(`/images/${name}.wasm`)).then(
		(m) => {
			console.log(`[code unit] ${name} compiled in ${(performance.now() - t).toFixed(0)} ms`);
			return (page.__monoCodeUnit = m);
		},
		(e) => {
			console.warn(`[code unit] ${name}: ${e}`);   // the runtime then compiles these methods itself
			return (page.__monoCodeUnit = undefined);
		}
	);
}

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
