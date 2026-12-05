import { test, expect, type Page, type BrowserContext } from "@playwright/test";

const versions = ["26.2", "1.21.4", "1.16.5", "1.13", "1.12.2", "1.8.9", "1.0"];
const errors = new WeakMap<BrowserContext, string[]>();
test.beforeEach(async ({ page, context }) => {
	errors.set(context, []);
	const track = (page: Page) => page.on("pageerror", error => errors.get(context)!.push(error.message));
	track(page); context.on("page", track);
	// Deterministic catalogue, no live Mojang or Microsoft account needed.
	await context.route("**/proxy/**", route => {
		const path = new URL(route.request().url()).pathname;
		const body = path.includes("piston-meta") ? { versions: versions.map(id => ({ id, type: "release" })) }
			: { versions: path.includes("fabric-loader") ? [{ version: "0.19.5" }] : versions.map(version => ({ version, type: "release" })) };
		return route.fulfill({ json: body });
	});
});
test.afterEach(async ({ context }) => { expect(errors.get(context)).toEqual([]); });

test("launcher loads independently of the .NET runtime and starts with a local profile", async ({ page }) => {
	const runtimeRequests: string[] = [];
	page.on("request", request => { if (request.url().includes("/_framework/")) runtimeRequests.push(request.url()); });
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeVisible();
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeEnabled();
	await expect(page.getByLabel("Game version", { exact: true })).toHaveValue("26.2");
	expect(runtimeRequests).toEqual([]);
});

test("custom names validate and persist without Microsoft sign-in", async ({ page }) => {
	const authRequests: string[] = [];
	page.on("request", request => { if (/login\.live|xboxlive|minecraftservices/.test(request.url())) authRequests.push(request.url()); });
	await page.goto("/");
	await page.getByRole("button", { name: "Player profile", exact: true }).click();
	await page.getByLabel("Player name", { exact: true }).fill("a name");
	await expect(page.getByRole("button", { name: "Use offline profile" })).toBeDisabled();
	await expect(page.getByText("Use 3–16 letters, numbers, or underscores.")).toBeVisible();
	await page.getByLabel("Player name", { exact: true }).fill("Alex_42");
	await page.getByRole("button", { name: "Use offline profile" }).click();
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(page.locator(".account-chip")).toContainText("Alex_42");
	await page.reload();
	await expect(page.locator(".account-chip")).toContainText("Alex_42");
	expect(authRequests).toEqual([]);
});

test("library reaches 1.0, forces Vanilla for legacy, and offers Fabric for modern releases", async ({ page }) => {
	await page.goto("/");
	await page.getByLabel("Mod loader", { exact: true }).selectOption("fabric");
	await expect(page.getByLabel("Fabric Loader version", { exact: true })).toBeVisible();
	await page.getByLabel("Game version", { exact: true }).selectOption("1.8.9");
	await expect(page.getByLabel("Mod loader", { exact: true })).toHaveValue("vanilla");
	await expect(page.getByLabel("Fabric Loader version", { exact: true })).toHaveCount(0);
	await page.getByRole("button", { name: "Version library", exact: true }).click();
	await page.getByRole("button", { name: "Legacy", exact: true }).click();
	await page.getByLabel("Search versions").fill("1.0");
	await page.getByRole("button", { name: /Minecraft 1\.0 Legacy/ }).click();
	await expect(page.getByLabel("Game version", { exact: true })).toHaveValue("1.0");
	await expect(page.locator(".legacy-note")).toBeVisible();
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeInViewport();
});

test("Microsoft remains optional and switching back never requires an account", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Player profile", exact: true }).click();
	await page.getByRole("button", { name: "Microsoft", exact: true }).click();
	await expect(page.getByRole("button", { name: "Sign in with Microsoft" })).toBeVisible();
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await expect(page.getByRole("button", { name: "Let’s play", exact: true }).last()).toBeDisabled();
	await page.getByRole("button", { name: "Player profile", exact: true }).click();
	await page.getByRole("button", { name: "Offline profile", exact: true }).click();
	await page.getByRole("button", { name: "Use offline profile" }).click();
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeEnabled();
});

test("file explorer and About dialogs open and close accessibly", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Files and mods", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "Files", exact: true })).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.getByRole("button", { name: "About TCMCraft", exact: true }).click();
	await expect(page.getByRole("dialog", { name: "About TCMCraft", exact: true })).toBeVisible();
	await page.getByRole("button", { name: "Close", exact: true }).click();
});

test("mobile navigation has labels and no horizontal overflow", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto("/");
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeVisible();
	await page.getByRole("button", { name: "Version library", exact: true }).click();
	await expect(page.getByRole("heading", { name: "Find your era." })).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

// Stub only the runtime boundary, not the launcher's install verification or
// profile handling. The full WASM runtime is built separately by make build.
const runtimeStub = `
const Module = { FS: {}, _emscripten_glfw3_get_frame_count: () => 0,
  _ikvm_wasm_memory_mb: () => 0, _ikvm_native_used_mb: () => 0,
  _ikvm_gc_heap_mb: () => 0, _ikvm_heap_top_mb: () => 0 };
const api = { PreInit: async () => {}, WatchMemoryUsage: () => {},
  Run: (...args) => { window.__launchArgs = args; return new Promise(() => {}); } };
export const dotnet = { instance: { config: { resources: {} } },
  withConfig() { return this; }, withModuleConfig() { return this; },
  withResourceLoader() { return this; }, withEnvironmentVariable() { return this; },
  withRuntimeOptions() { return this; }, async create() { return { Module,
    getConfig: () => ({ mainAssemblyName: 'test' }), getAssemblyExports: async () => ({ IkvmWasm: api }),
    runMain: async () => {} }; } };
`;

test("cached offline launch passes only the custom name and a zero token to the runtime", async ({ page, context }) => {
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ contentType: "application/javascript", body: runtimeStub }));
	await page.goto("/");
	await page.evaluate(async () => {
		const root = await navigator.storage.getDirectory();
		const mc = await root.getDirectoryHandle("ikvmcraft", { create: true });
		const versions = await mc.getDirectoryHandle("versions", { create: true });
		const version = await versions.getDirectoryHandle("26.2", { create: true });
		async function write(dir: FileSystemDirectoryHandle, name: string, data: string | Uint8Array) {
			const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
			await writable.write(data); await writable.close();
		}
		await write(version, "version.json", JSON.stringify({ id: "26.2", libraries: [], downloads: { client: { url: "unused", size: 22 } }, assetIndex: { id: "test", url: "unused" } }));
		const jar = new Uint8Array(22); jar.set([80, 75, 5, 6]);
		await write(version, "client.jar", jar);
		const indexes = await (await mc.getDirectoryHandle("assets", { create: true })).getDirectoryHandle("indexes", { create: true });
		await write(indexes, "test.json", '{"objects":{}}');
	});
	await page.getByRole("button", { name: "Player profile", exact: true }).click();
	await page.getByLabel("Player name", { exact: true }).fill("LocalMiner");
	await page.getByRole("button", { name: "Use offline profile" }).click();
	const afterClick: string[] = [];
	context.on("request", request => afterClick.push(request.url()));
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	await expect.poll(() => game.evaluate(() => (window as any).__launchArgs)).toEqual(["26.2", "LocalMiner", "", "0", "legacy"]);
	expect(afterClick.filter(url => /proxy|login|xbox|minecraftservices|bench\.jar/.test(url))).toEqual([]);
});

test("missing runtime displays a helpful error and closing the popup preserves the launcher", async ({ page, context }) => {
	await context.route("**/_framework/dotnet.js*", route => route.fulfill({ status: 404, contentType: "application/javascript", body: "" }));
	await page.goto("/");
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	await expect(game.getByRole("alert")).toContainText("runtime is not available");
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeVisible();
	await expect(page.locator("canvas,iframe")).toHaveCount(0);
	expect(await game.evaluate(() => window.opener === null)).toBe(true);
	const closed = game.waitForEvent("close");
	await game.getByRole("button", { name: "Back to launcher", exact: true }).click({ noWaitAfter: true });
	await closed;
	await expect(page.getByRole("button", { name: "Play offline", exact: true })).toBeEnabled();
});

test("blocked popups give a retryable message without navigating away", async ({ page, context }) => {
	await page.goto("/");
	await page.evaluate(() => { window.open = () => null; });
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	await expect(page.getByRole("alert")).toContainText("Allow pop-ups for this site");
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeVisible();
	expect(context.pages()).toHaveLength(1);
});

test("a game window with no valid handoff cannot start an unintended session", async ({ page }) => {
	await page.goto("/game.html#tcmcraft=launch&version=../bad&loader=vanilla&mode=offline&name=Player");
	await expect(page.getByRole("alert")).toContainText("press Play in the launcher");
	await expect(page.locator("canvas")).toHaveCount(0);
});
