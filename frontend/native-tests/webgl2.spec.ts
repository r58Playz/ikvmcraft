import { test, expect } from "@playwright/test";

for (const variant of ["main", "worker"]) {
	for (const gpu of ["missing", "forbidden"]) {
		test(`desktop OpenGL draws and reads real pixels on ${variant} with WebGPU ${gpu}`, async ({ page }) => {
			const pageErrors: string[] = [];
			page.on("pageerror", error => pageErrors.push(error.message));
			await page.addInitScript(gpu => {
				(window as any).__gpuAccesses = 0;
				Object.defineProperty(navigator, "gpu", {
					configurable: true,
					get: () => {
						if (gpu === "missing") return undefined;
						(window as any).__gpuAccesses++;
						throw new Error("WebGPU access is forbidden in this native test");
					},
				});
			}, gpu);
			await page.goto(`/?variant=${variant}`);
			await expect.poll(() => page.evaluate(() => (window as any).__nativeWebgl2?.exitCode)).not.toBeNull();
			const state = await page.evaluate(() => (window as any).__nativeWebgl2);
			await test.info().attach("native-result.json", { body: JSON.stringify(state, null, 2), contentType: "application/json" });
			expect(state.errors).toEqual([]);
			expect(pageErrors).toEqual([]);
			expect(state.exitCode).toBe(0);
			expect(state.version).toContain("gl4es");
			expect(state.result).toEqual({ webglVersion: 2, browserThread: variant === "main" ? 1 : 0, pixelChecks: 4, webgpuAccesses: 0 });
			expect(state.lines.filter((line: string) => line.startsWith("TCM_WEBGL2_PIXEL "))).toEqual([
				"TCM_WEBGL2_PIXEL fixed_inside 255 0 0 255", "TCM_WEBGL2_PIXEL fixed_outside 0 0 255 255",
				"TCM_WEBGL2_PIXEL shader_inside 0 255 0 255", "TCM_WEBGL2_PIXEL shader_outside 0 0 255 255",
			]);
			expect(await page.evaluate(() => (window as any).__gpuAccesses)).toBe(0);
		});
	}
}

test("a blocked WebGL 2 context fails instead of passing a context-only probe or using WebGL 1", async ({ page }) => {
	await page.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (name: any, ...args: any[]): any {
			if (name === "webgl2") return null;
			return (original as any).call(this, name, ...args);
		};
	});
	await page.goto("/?variant=main");
	await expect.poll(() => page.evaluate(() => (window as any).__nativeWebgl2?.exitCode)).not.toBeNull();
	const state = await page.evaluate(() => (window as any).__nativeWebgl2);
	expect(state.exitCode).not.toBe(0);
	expect(state.result).toBeNull();
	expect(state.errors.join("\n")).toContain("A real WebGL 2 context is required");
});

test("a context and procedure table cannot pass without drawing the expected pixels", async ({ page }) => {
	await page.addInitScript(() => {
		WebGL2RenderingContext.prototype.drawArrays = () => {};
	});
	await page.goto("/?variant=main");
	await expect.poll(() => page.evaluate(() => (window as any).__nativeWebgl2?.exitCode)).not.toBeNull();
	const state = await page.evaluate(() => (window as any).__nativeWebgl2);
	expect(state.exitCode).not.toBe(0);
	expect(state.result).toBeNull();
	expect(state.errors.join("\n")).toMatch(/TCM_WEBGL2_FAIL (fixed_inside|shader_inside)/);
});
