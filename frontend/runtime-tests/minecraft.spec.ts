import { test, expect } from "@playwright/test";

const version = process.env.TCM_TEST_MINECRAFT_VERSION || "26.2";
const gpuGuard = `
globalThis.__webGpuAccesses = 0;
Object.defineProperty(navigator, 'gpu', { configurable: true, get() {
  ++globalThis.__webGpuAccesses;
  console.error('TCM_FORBIDDEN_WEBGPU_ACCESS');
  throw new Error('This Minecraft integration test forbids WebGPU');
} });
`;

test(`Minecraft ${version} reaches its real title screen and renders over WebGL2`, async ({ page, context }, info) => {
	const logs: string[] = [];
	const startupLogs: string[] = [];
	const errors: string[] = [];
	const guardedWorkerScripts = new Set<string>();
	let guardsReady = 0;
	let nativeWebGl2 = false;
	let gameExited = false;
	const assertClientRunning = () => {
		if (errors.length) throw new Error(errors.join("\n"));
		if (gameExited) throw new Error("The real Minecraft client exited before completing the render gate. See minecraft-runtime-output.");
	};
	page.on("console", message => {
		const line = message.text();
		if (startupLogs.length < 200) startupLogs.push(line);
		logs.push(line);
		if (logs.length > 6000) logs.shift();
		if (line.includes("[graphics] WebGL2 / native desktop-GL compatibility")) nativeWebGl2 = true;
		if (line === "Exited") gameExited = true;
		if (line.startsWith("TCM_REAL_INSTALL") || line.includes("[graphics]") || line === "dotnet initialized" || line === "Exited") console.info("[real-minecraft]", line);
		if (line.includes("TCM_WORKER_WEBGPU_GUARD_READY")) guardsReady++;
		if (line.includes("TCM_FORBIDDEN_WEBGPU_ACCESS")) errors.push(line);
	});
	page.on("pageerror", error => errors.push(error.stack || error.message));
	await context.addInitScript(gpuGuard);
	await context.addInitScript(() => {
		localStorage.setItem("dls-tcmcraft-launcher-1", JSON.stringify({ version: "26.2", graphics: "webgl2", loader: "vanilla", fabric: "0.19.5", accountMode: "offline", offlineName: "WebGlMiner" }));
	});
	// Instrument the REAL .NET pthread bootstrap, not a replacement runtime.
	// The first import is evaluated before the bootstrap's other dependencies.
	await context.route("**/_framework/*worker*", async route => {
		const response = await route.fetch();
		if (!response.ok()) return route.fulfill({ response });
		const url = route.request().url();
		const original = await response.text();
		guardedWorkerScripts.add(url);
		const guard = gpuGuard + "\nconsole.debug('TCM_WORKER_WEBGPU_GUARD_READY');\n";
		const prefix = /\.mjs(?:\?|$)/.test(url)
			? `import ${JSON.stringify("data:text/javascript," + encodeURIComponent(guard))};\n`
			: guard;
		await route.fulfill({ response, body: prefix + original, contentType: "application/javascript" });
	});

	try {
		await page.goto("/");
		// Exercise the application's real installer into OPFS. Minecraft's files
		// come from the official metadata/download endpoints, not a checked-in jar
		// or a fabricated 22-byte ZIP fixture used by the lightweight UI tests.
		await page.evaluate(async version => {
			const source = "/src/minecraft.ts";
			const installer = await import(/* @vite-ignore */ source);
			let previous = "";
			await installer.downloadFabricMinecraftVersionToOpfs(version, {
				useFabric: false,
				onProgress(progress: { phase: string; completedFiles: number; totalFiles: number }) {
					if (progress.phase !== previous) console.info("TCM_REAL_INSTALL", progress.phase, progress.totalFiles);
					previous = progress.phase;
				},
			});
		}, version);

		const query = new URLSearchParams({
			"wj.IKVM_GAME_OPTIONS": "renderDistance:2,simulationDistance:2,maxFps:30,enableVsync:false,mipmapLevels:0,graphicsMode:0,soundCategory_master:0,onboardAccessibility:false,guiScale:2,tutorialStep:none",
		});
		const hash = new URLSearchParams({ tcmcraft: "launch", version, loader: "vanilla", mode: "offline", name: "WebGlMiner", graphics: "webgl2" });
		await page.goto(`/game.html?${query}#${hash}`);
		await expect.poll(async () => {
			assertClientRunning();
			const alert = await page.getByRole("alert").allTextContents();
			if (alert.length) throw new Error(alert.join("\n"));
			return page.evaluate(() => (window as any).wasm?.Module?._emscripten_glfw3_get_frame_count?.() || 0);
		}, { timeout: 10 * 60_000, message: "The real Minecraft client must present frames, not just initialize Java" }).toBeGreaterThan(60);

		await expect.poll(async () => {
			assertClientRunning();
			return page.evaluate(async () => {
				const api = (window as any).wasm?.exports?.IkvmWasm;
				return api?.GetMinecraftScreen ? await api.GetMinecraftScreen() : "missing-diagnostic";
			});
		}, { timeout: 5 * 60_000, message: "Minecraft must finish resource loading and reach its actual TitleScreen" }).toContain("TitleScreen");

		// The reflected screen must be unobscured, then actually receive render
		// frames before sampling. A previous splash frame is not game evidence.
		const beforeTitleFrames = await page.evaluate(() => (window as any).wasm.Module._emscripten_glfw3_get_frame_count());
		await expect.poll(() => {
			assertClientRunning();
			return page.evaluate(() => (window as any).wasm.Module._emscripten_glfw3_get_frame_count());
		}).toBeGreaterThan(beforeTitleFrames + 3);

		const pixels = await page.evaluate(() => {
			const game = document.querySelector<HTMLCanvasElement>("#canvas")!;
			const copy = document.createElement("canvas");
			copy.width = 128; copy.height = 72;
			const ctx = copy.getContext("2d")!;
			ctx.drawImage(game, 0, 0, copy.width, copy.height);
			const data = ctx.getImageData(0, 0, copy.width, copy.height).data;
			const colors = new Set<number>();
			let nonBlack = 0;
			for (let i = 0; i < data.length; i += 4) {
				const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
				colors.add((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3));
				if (r + g + b > 30) nonBlack++;
			}
			return { colors: colors.size, nonBlackFraction: nonBlack / (data.length / 4), width: game.width, height: game.height,
				webgpuAccesses: (window as any).__webGpuAccesses };
		});
		expect(pixels.colors).toBeGreaterThan(32);
		expect(pixels.nonBlackFraction).toBeGreaterThan(0.1);
		expect(pixels.webgpuAccesses).toBe(0);
		expect(guardedWorkerScripts.size, "The .NET render workers must also forbid WebGPU").toBeGreaterThan(0);
		expect(guardsReady).toBeGreaterThan(0);
		expect(errors).toEqual([]);
		expect(nativeWebGl2).toBe(true);
		await info.attach("actual-minecraft-webgl2-pixels", { body: JSON.stringify({ version, ...pixels, guardedWorkerScripts: [...guardedWorkerScripts], guardsReady }, null, 2), contentType: "application/json" });
		console.info("TCM_MINECRAFT_WEBGL2_PASS", JSON.stringify({ version, ...pixels, guardsReady }));
	} finally {
		await info.attach("minecraft-runtime-output", { body: "=== Startup context ===\n" + startupLogs.join("\n") + "\n=== Latest runtime output ===\n" + logs.join("\n") + "\n" + errors.join("\n"), contentType: "text/plain" });
		if (!page.isClosed()) await info.attach("minecraft-window", { body: await page.screenshot(), contentType: "image/png" });
	}
});
