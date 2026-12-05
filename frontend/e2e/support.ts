import { expect, type BrowserContext, type Page } from "@playwright/test";

/** Assert the stub runtime's actual arguments, not the URL or stored profile. */
export async function expectRuntimeLaunchArgs(page: Page, expected: string[]): Promise<void> {
	// The page event can expose about:blank before game.html commits, and
	// Pages may reload once for isolation. Unlike evaluate inside expect.poll,
	// this waiter is reinstalled when navigation replaces its execution context.
	const args = await page.waitForFunction(() => (window as any).__launchArgs);
	try { expect(await args.jsonValue()).toEqual(expected); }
	finally { await args.dispose(); }
}

/** Like the argument waiter, survive replacement of the popup's first document. */
export async function expectRuntimeGraphicsBackend(page: Page, expected: "webgpu" | "webgl2"): Promise<void> {
	const backend = await page.waitForFunction(() => (window as any).__runtimeEnvironment?.TCM_GRAPHICS_BACKEND);
	try { expect(await backend.jsonValue()).toBe(expected); }
	finally { await backend.dispose(); }
}

type GpuOutcome = "available" | "missing" | "null" | "rejected" | "pending";

/** Never depend on the test machine's headless GPU or driver blocklist. */
export async function mockWebGpu(context: BrowserContext, outcomes: { launcher?: GpuOutcome; game?: GpuOutcome } = {}): Promise<void> {
	const launcher = outcomes.launcher ?? "available";
	const game = outcomes.game ?? launcher;
	await context.addInitScript(({ launcher, game }) => {
		const state: { outcome: GpuOutcome; requests: unknown[]; resolve?: (adapter: object | null) => void } = {
			outcome: location.pathname.endsWith("/game.html") ? game : launcher,
			requests: [],
		};
		(window as any).__webGpuMock = state;
		const gpu = {
			async requestAdapter(options: unknown) {
				state.requests.push(options);
				if (state.outcome === "rejected") throw new Error("Mock GPU process rejected the adapter request");
				if (state.outcome === "null") return null;
				if (state.outcome === "pending") return new Promise<object | null>(resolve => { state.resolve = resolve; });
				return { requestDevice() { throw new Error("The preflight must not allocate a GPU device"); } };
			},
		};
		Object.defineProperty(navigator, "gpu", { configurable: true, get: () => state.outcome === "missing" ? undefined : gpu });
	}, { launcher, game });
}

// Stub only the runtime boundary, not the launcher's install verification,
// graphics/error handling or profile handoff. These tests do not run Minecraft.
export function runtimeStub(run = "return new Promise(() => {});"): string {
	return `
const Module = { FS: {}, _emscripten_glfw3_get_frame_count: () => 0,
  _ikvm_wasm_memory_mb: () => 0, _ikvm_native_used_mb: () => 0,
  _ikvm_gc_heap_mb: () => 0, _ikvm_heap_top_mb: () => 0 };
const api = { PreInit: async () => {}, WatchMemoryUsage: (_delay, callback) => { window.__watchMemory = callback; },
  Run: (...args) => { window.__launchArgs = args; ${run} } };
export const dotnet = { instance: { config: { resources: {} } },
  withConfig() { return this; }, withModuleConfig() { return this; },
  withResourceLoader() { return this; }, withEnvironmentVariable(name, value) { (window.__runtimeEnvironment ||= {})[name] = value; return this; },
  withRuntimeOptions() { return this; }, async create() { return { Module,
    getConfig: () => ({ mainAssemblyName: 'test' }), getAssemblyExports: async () => ({ IkvmWasm: api }),
    runMain: async () => {} }; } };
`;
}

/** A minimal, structurally valid cached install; no game downloads or account. */
export async function cacheMinecraft(page: Page): Promise<void> {
	await page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const mc = await root.getDirectoryHandle("ikvmcraft", { create: true });
		const versions = await mc.getDirectoryHandle("versions", { create: true });
		const version = await versions.getDirectoryHandle("26.2", { create: true });
		async function write(dir: FileSystemDirectoryHandle, name: string, data: string | Uint8Array<ArrayBuffer>) {
			const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
			await writable.write(data); await writable.close();
		}
		await write(version, "version.json", JSON.stringify({ id: "26.2", libraries: [], downloads: { client: { url: "unused", size: 22 } }, assetIndex: { id: "test", url: "unused" } }));
		const jar = new Uint8Array(22); jar.set([80, 75, 5, 6]);
		await write(version, "client.jar", jar);
		const indexes = await (await mc.getDirectoryHandle("assets", { create: true })).getDirectoryHandle("indexes", { create: true });
		await write(indexes, "test.json", '{"objects":{}}');
	});
}
