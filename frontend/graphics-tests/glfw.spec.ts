import { test, expect } from "@playwright/test";

test.beforeAll(async ({ request }) => {
	const response = await request.get("/test-info.json");
	expect(response.ok()).toBe(true);
	const identity = await response.json();
	console.info("TCM_NATIVE_TEST_LINK", JSON.stringify(identity));
	expect(identity.exceptionHandling, "Native libraries must match the pinned .NET/wink exception ABI").toBe("wasm-standard");
	if (process.env.CI) expect(identity.wink, "CI must link real wink, not a substitute library").toBe("real");
});

for (const { variant, core } of [{ variant: "main", core: false }, { variant: "worker", core: false }, { variant: "worker", core: true }]) {
	test(`actual GLFW routes desktop GL/GLSL 330 and presents real WebGL2 pixels on ${variant} (${core ? "core" : "compatibility"})`, async ({ page }) => {
		const errors: string[] = [];
		page.on("pageerror", error => errors.push(error.message));
		await page.addInitScript(() => {
			(window as any).__gpuAccesses = 0;
			Object.defineProperty(navigator, "gpu", { configurable: true, get() {
				(window as any).__gpuAccesses++;
				throw new Error("WebGPU is forbidden in the GLFW integration test");
			} });
		});
		await page.goto(`/?variant=${variant}${core ? "&core" : ""}`);
		// WasmFS forwards pthread stdout asynchronously; a successful exit can
		// arrive just before the final native readback report. Require both.
		await expect.poll(() => page.evaluate(() => {
			const state = (window as any).__nativeWebgl2;
			return state?.exitCode != null && (state.exitCode !== 0 || state.result !== null);
		})).toBe(true);
		const state = await page.evaluate(() => (window as any).__nativeWebgl2);
		await test.info().attach("glfw-native-result.json", { body: JSON.stringify(state, null, 2), contentType: "application/json" });
		expect(state.errors).toEqual([]);
		expect(errors).toEqual([]);
		expect(state.exitCode).toBe(0);
		expect(state.version).toContain("TCMCraft WebGL2");
		expect(state.result).toEqual({ webglVersion: 2, browserThread: variant === "main" ? 1 : 0, pixelChecks: core ? 2 : 4, webgpuAccesses: 0 });
		expect(state.lines.filter((line: string) => line.startsWith("TCM_WEBGL2_PIXEL "))).toEqual([
			...core ? [] : ["TCM_WEBGL2_PIXEL fixed_inside 255 0 0 255", "TCM_WEBGL2_PIXEL fixed_outside 0 0 255 255"],
			"TCM_WEBGL2_PIXEL shader_inside 0 255 0 255", "TCM_WEBGL2_PIXEL shader_outside 0 0 255 255",
		]);
		expect(await page.evaluate(() => (window as any).__gpuAccesses)).toBe(0);
	});
}

test("GLFW cannot initialize a desktop window when WebGL2 is unavailable", async ({ page }) => {
	await page.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (name: any, ...args: any[]): any {
			return name === "webgl2" ? null : (original as any).call(this, name, ...args);
		};
		const offscreen = OffscreenCanvas.prototype.getContext;
		OffscreenCanvas.prototype.getContext = function (name: any, ...args: any[]): any {
			return name === "webgl2" ? null : (offscreen as any).call(this, name, ...args);
		};
	});
	await page.goto("/");
	await expect.poll(() => page.evaluate(() => (window as any).__nativeWebgl2?.exitCode)).not.toBeNull();
	const state = await page.evaluate(() => (window as any).__nativeWebgl2);
	expect(state.exitCode).not.toBe(0);
	expect(state.result).toBeNull();
	expect(state.errors.join("\n")).toContain("GLFW did not create a desktop-GL window over WebGL2");
});

test("GLFW and a proc table cannot pass without rasterizing the expected native pixels", async ({ page }) => {
	await page.addInitScript(() => { WebGL2RenderingContext.prototype.drawArrays = () => {}; });
	await page.goto("/");
	await expect.poll(() => page.evaluate(() => (window as any).__nativeWebgl2?.exitCode)).not.toBeNull();
	const state = await page.evaluate(() => (window as any).__nativeWebgl2);
	expect(state.exitCode).not.toBe(0);
	expect(state.result).toBeNull();
	expect(state.errors.join("\n")).toMatch(/TCM_WEBGL2_FAIL (fixed_inside|shader_inside)/);
});
