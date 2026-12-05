import { test, expect } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { mockWebGpu } from "./support";

// Exercise the actual production bundle at a GitHub Pages repository path,
// without COOP/COEP server headers. This fixture intentionally serves only the
// frontend, not the separately built runtime or Minecraft files.
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
let server: Server;
let origin: string;
test.beforeAll(async () => {
	server = createServer(async (req, res) => {
		const path = new URL(req.url!, "http://localhost").pathname;
		if (!path.startsWith("/tcmcraft/") || path.startsWith("/tcmcraft/_framework/")) { res.writeHead(404); res.end(); return; }
		const file = resolve(dist, path.slice("/tcmcraft/".length) || "index.html");
		if (!file.startsWith(dist.replace(/\/$/, "") + sep)) { res.writeHead(403); res.end(); return; }
		try {
			const body = await readFile(file);
			const type: Record<string, string> = { ".html": "text/html", ".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".woff2": "font/woff2" };
			res.writeHead(200, { "Content-Type": type[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
			res.end(body);
		} catch { res.writeHead(404); res.end(); }
	});
	await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
	origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
test.afterAll(async () => { await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done())); });

test("Pages project builds isolate a game popup automatically and keep repository-relative asset paths", async ({ page, context }) => {
	await mockWebGpu(context);
	const errors: string[] = [];
	page.on("pageerror", error => errors.push(error.message));
	context.on("page", popup => popup.on("pageerror", error => errors.push(error.message)));
	// The catalogue uses its bundled fallback. Never contact a public Wisp
	// server from a launcher/deployment test.
	await context.routeWebSocket(/anura\.pro/, socket => socket.close());
	const paths: string[] = [];
	context.on("request", request => { if (request.url().startsWith(origin)) paths.push(new URL(request.url()).pathname); });
	await page.goto(`${origin}/tcmcraft/`);
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeVisible();
	expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
	await page.getByLabel("Game version", { exact: true }).selectOption("1.0");
	await page.getByRole("button", { name: "Player profile", exact: true }).click();
	await page.getByLabel("Player name", { exact: true }).fill("PagesMiner");
	await page.getByRole("button", { name: "Use offline profile" }).click();
	const created = context.waitForEvent("page");
	await page.getByRole("button", { name: "Play offline", exact: true }).click();
	const game = await created;
	// A frontend-only build must clearly report its genuinely absent runtime,
	// not fail on cross-origin isolation or fetch outside the repository path.
	await expect(game.getByRole("alert")).toContainText("runtime is not available", { timeout: 20000 });
	expect(await game.evaluate(() => ({ isolated: crossOriginIsolated, shared: typeof SharedArrayBuffer, controlled: !!navigator.serviceWorker.controller, opener: window.opener, hash: location.hash }))).toEqual({ isolated: true, shared: "function", controlled: true, opener: null, hash: "" });
	await expect(game.locator(".game-title")).toContainText("Minecraft 1.0");
	await expect(game.locator(".game-title")).toContainText("PagesMiner");
	await expect(page.getByRole("heading", { name: "Make yourself at home." })).toBeVisible();
	await expect(page.locator("iframe,canvas")).toHaveCount(0);
	expect(paths).toContain("/tcmcraft/coi-serviceworker.js");
	expect(paths).toContain("/tcmcraft/_framework/dotnet.js");
	expect(paths.every(path => path.startsWith("/tcmcraft/"))).toBe(true);
	expect(await game.evaluate(() => caches.keys())).toEqual([]);
	expect(errors).toEqual([]);
});
