import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: true,
	workers: process.env.CI ? 2 : undefined,
	// Keep failure details available as check annotations as well as artifacts.
	// This is diagnostic coverage, not a retry that can hide a failing test.
	reporter: process.env.CI
		? [["list"], ["github"], ["json", { outputFile: "test-results/results.json" }]]
		: "list",
	use: {
		...devices["Desktop Chrome"],
		baseURL: "http://127.0.0.1:5021",
		trace: "retain-on-failure",
		launchOptions: {
			executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
			args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
		},
	},
	webServer: {
		command: "VITE_HTTP=1 pnpm dev",
		url: "http://127.0.0.1:5021",
		reuseExistingServer: !process.env.CI,
	},
});
