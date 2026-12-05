import { defineConfig, devices } from "@playwright/test";

/** Slow, real game/runtime tests. These never substitute a dotnet/Java/GL stub. */
export default defineConfig({
	testDir: "./runtime-tests",
	outputDir: "./runtime-test-results",
	workers: 1,
	timeout: 25 * 60_000,
	expect: { timeout: 10 * 60_000 },
	reporter: process.env.CI
		? [["list"], ["github"], ["json", { outputFile: "runtime-test-results/results.json" }]]
		: "list",
	use: {
		...devices["Desktop Chrome"],
		viewport: { width: 1100, height: 850 },
		baseURL: "http://127.0.0.1:5021",
		trace: "off", // Do not duplicate hundreds of MiB of runtime/game downloads.
		launchOptions: {
			executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
			args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-features=WebGPU"],
		},
	},
	webServer: {
		command: "VITE_HTTP=1 pnpm dev",
		url: "http://127.0.0.1:5021",
		reuseExistingServer: !process.env.CI,
	},
});
