import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { cacheMinecraft, expectRuntimeGraphicsBackend, mockWebGpu, runtimeStub } from "./support";

const gameUrl = "/game.html#tcmcraft=launch&version=26.2&loader=vanilla&mode=offline&name=TabletMiner&graphics=webgpu";
const errors = new WeakMap<BrowserContext, string[]>();
test.beforeEach(async ({ page, context }) => {
	errors.set(context, []);
	// These existing regression cases explicitly exercise the retained WebGPU
	// path. Automatic/WebGL2 selection is covered separately below.
	await context.addInitScript(() => {
		const settings = JSON.parse(localStorage.getItem("dls-tcmcraft-launcher-1") || "{}");
		if (!settings.graphics) localStorage.setItem("dls-tcmcraft-launcher-1", JSON.stringify({ ...settings, graphics: "webgpu" }));
	});
	const track = (page: Page) => page.on("pageerror", error => errors.get(context)!.push(error.message));
	track(page); context.on("page", track);
	await context.route("**/proxy/**", route => route.fulfill({ json: { versions: [] } }));
});
test.afterEach(async ({ context }) => { expect(errors.get(context)).toEqual([]); });

for (const [outcome, message] of [
	["missing", "WebGPU is unavailable in this browser"],
	["null", "No usable WebGPU adapter was found"],
	["rejected", "could not complete the WebGPU adapter check"],
] as const) {
	test(`game preflight reports ${outcome} WebGPU before loading runtime or game files`, async ({ page, context }) => {
		await mockWebGpu(context, { game: outcome });
		const startupRequests: string[] = [];
		context.on("request", request => { if (/_framework|\/proxy\//.test(request.url())) startupRequests.push(request.url()); });
		await page.goto(gameUrl);
		await expect(page.getByRole("alert")).toContainText(message);
		await expect(page.getByRole("heading", { name: "Graphics unavailable." })).toBeVisible();
		await expect(page.getByRole("button", { name: "Try again", exact: true })).toBeEnabled();
		expect(startupRequests).toEqual([]);
		expect(await page.evaluate(() => (window as any).__webGpuMock.requests)).toEqual(outcome === "missing" ? [] : [{ powerPreference: "high-performance" }]);
	});
}

test("launcher blocks an unavailable adapter, explains why on mobile, and can recheck", async ({ page, context }) => {
	await mockWebGpu(context, { launcher: "null" });
	await page.setViewportSize({ width: 390, height: 844 });
	const runtimeRequests: string[] = [];
	context.on("request", request => { if (request.url().includes("/_framework/")) runtimeRequests.push(request.url()); });
	await page.goto("/");
	await expect(page.getByRole("alert")).toContainText("No usable WebGPU adapter was found");
	await expect(page.getByRole("alert")).toContainText("Select WebGL2 (experimental)");
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeDisabled();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
	expect(context.pages()).toHaveLength(1);
	await page.evaluate(() => { (window as any).__webGpuMock.outcome = "available"; });
	await page.getByRole("button", { name: "Check graphics again", exact: true }).click();
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeEnabled();
	await expect(page.getByRole("alert")).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).__webGpuMock.requests)).toEqual([
		{ powerPreference: "high-performance" }, { powerPreference: "high-performance" },
	]);
	expect(runtimeRequests).toEqual([]);
});

test("Play stays disabled while the asynchronous adapter check is pending", async ({ page, context }) => {
	await mockWebGpu(context, { launcher: "pending" });
	await page.goto("/");
	await expect(page.getByRole("status")).toContainText("Checking graphics");
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeDisabled();
	await page.evaluate(() => (window as any).__webGpuMock.resolve({}));
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeEnabled();
});

test("popup rechecks its own adapter, and a retry probes again before runtime initialization", async ({ page, context }) => {
	await mockWebGpu(context, { game: "null" });
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ status: 404, contentType: "application/javascript", body: "" }));
	const runtimeRequests: string[] = [];
	context.on("request", request => { if (request.url().includes("/_framework/")) runtimeRequests.push(request.url()); });
	await page.goto("/");
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	await expect(game.getByRole("alert")).toContainText("No usable WebGPU adapter was found");
	expect(runtimeRequests).toEqual([]);
	await game.evaluate(() => { (window as any).__webGpuMock.outcome = "available"; });
	await game.getByRole("button", { name: "Try again", exact: true }).click();
	await expect(game.getByRole("alert")).toContainText("runtime is not available");
	expect(runtimeRequests).toHaveLength(1);
	expect(await game.evaluate(() => (window as any).__webGpuMock.requests)).toHaveLength(2);
});

for (const failure of [
	{ name: "adapter", message: "No usable WebGPU adapter was found", lines: ["wink: no WebGPU adapter", "wink: no WebGPU adapter or device", "Window$WindowInitFailed: No supported graphics backend was found."] },
	{ name: "device", message: "could not create a WebGPU device", lines: ["wink: requesting a WebGPU device failed: OperationError: required limits"] },
	{ name: "backend", message: "could not create a supported graphics backend", lines: ["Window$WindowInitFailed: No supported graphics backend was found."] },
]) {
	test(`a native ${failure.name} failure is not shown as a normal game closure when Java returns`, async ({ page, context }) => {
		await mockWebGpu(context);
		const stub = runtimeStub(`for (const line of ${JSON.stringify(failure.lines)}) console.error(line); return Promise.resolve();`);
		await context.route("**/_framework/dotnet.js*", route => route.fulfill({ contentType: "application/javascript", body: stub }));
		await page.goto("/");
		await cacheMinecraft(page);
		const created = context.waitForEvent("page");
		await page.getByRole("button", { name: "Play offline", exact: true }).click();
		const game = await created;
		await expect(game.getByRole("alert")).toContainText(failure.message);
		await expect(game.getByRole("heading", { name: "Graphics unavailable." })).toBeVisible();
		await expect(game.getByText("Minecraft has closed.", { exact: false })).toHaveCount(0);
		// A native runtime can't safely be relaunched in the same page.
		await expect(game.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
		expect(await game.evaluate(() => (window as any).__watchMemory(1))).toBe(true);
	});
}

test("optional backend warnings and offline-profile 401s do not turn normal closure into a graphics error", async ({ page, context }) => {
	await mockWebGpu(context);
	const stub = runtimeStub(`console.warn('Failed to create backend Vulkan: Vulkan loader library is missing'); console.debug('[IKVM] loading Window$WindowInitFailed'); console.error('Failed to fetch user properties: 401'); return Promise.resolve();`);
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ contentType: "application/javascript", body: stub }));
	await page.goto("/");
	await cacheMinecraft(page);
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	await expect(game.getByText("Minecraft has closed.", { exact: false })).toBeVisible();
	await expect(game.getByRole("alert")).toHaveCount(0);
	expect(await game.evaluate(() => (window as any).__watchMemory(1))).toBe(true);
});

test("an unrelated runtime rejection still shows its original error", async ({ page, context }) => {
	await mockWebGpu(context);
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ contentType: "application/javascript", body: runtimeStub("throw new Error('Runtime execution failed');") }));
	await page.goto("/");
	await cacheMinecraft(page);
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	await expect(game.getByRole("alert")).toContainText("Runtime execution failed");
	await expect(game.getByText("Minecraft has closed.", { exact: false })).toHaveCount(0);
	expect(await game.evaluate(() => (window as any).__watchMemory(1))).toBe(true);
});


test("forced native WebGL2 is handed into the runtime without touching WebGPU", async ({ page, context }) => {
	await context.addInitScript(() => {
		localStorage.setItem("dls-tcmcraft-launcher-1", JSON.stringify({ graphics: "webgl2", version: "26.2", loader: "vanilla", fabric: "0.19.5", accountMode: "offline", offlineName: "TabletMiner" }));
		(window as any).__gpuReads = 0;
		Object.defineProperty(navigator, "gpu", { configurable: true, get() { (window as any).__gpuReads++; throw new Error("WebGPU must not be read"); } });
	});
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ contentType: "application/javascript", body: runtimeStub() }));
	await page.goto("/");
	await expect(page.getByRole("status")).toContainText("WebGL2 selected");
	await cacheMinecraft(page);
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	await expectRuntimeGraphicsBackend(game, "webgl2");
	expect(await game.evaluate(() => (window as any).__gpuReads)).toBe(0);
	expect(await page.evaluate(() => (window as any).__gpuReads)).toBe(0);
	await expect(game.getByRole("alert")).toHaveCount(0);
});

test("native backend assertion survives replacement of the popup's initial document", async ({ page, context }) => {
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ contentType: "application/javascript", body: runtimeStub() }));
	await page.goto("/");
	await cacheMinecraft(page);
	const created = context.waitForEvent("page");
	await page.evaluate(() => { window.open("about:blank", "_blank"); });
	const game = await created;
	await game.evaluate(() => {
		window.opener = null;
		(window as any).__runtimeEnvironment = {};
		Object.defineProperty((window as any).__runtimeEnvironment, "TCM_GRAPHICS_BACKEND", { get() {
			(window as any).__runtimeBackendRead = true;
			return new Promise(() => {});
		} });
	});
	const assertion = expectRuntimeGraphicsBackend(game, "webgl2");
	await game.waitForFunction(() => (window as any).__runtimeBackendRead);
	await Promise.all([
		assertion,
		game.goto("/game.html#tcmcraft=launch&version=26.2&loader=vanilla&mode=offline&name=RaceMiner&graphics=webgl2"),
	]);
});

test("automatic selection uses WebGL2 when no WebGPU adapter exists", async ({ page, context }) => {
	await context.addInitScript(() => localStorage.setItem("dls-tcmcraft-launcher-1", JSON.stringify({ graphics: "auto" })));
	await mockWebGpu(context, { launcher: "null" });
	await page.goto("/");
	await expect(page.getByRole("status")).toContainText("WebGL2 selected");
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeEnabled();
});
