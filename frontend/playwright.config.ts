import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "./e2e",
	fullyParallel: true,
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
