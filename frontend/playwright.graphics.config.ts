import { defineConfig } from "@playwright/test";

/** Actual shipping GLFW + native compatibility, not the managed/game test. */
export default defineConfig({
	testDir: "./graphics-tests",
	outputDir: "./graphics-test-results",
	workers: 1,
	timeout: 45_000,
	expect: { timeout: 30_000 },
	reporter: process.env.CI ? [["list"], ["github"]] : "list",
	use: {
		baseURL: "http://127.0.0.1:5034",
		trace: "retain-on-failure",
		launchOptions: {
			executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
			args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-features=WebGPU"],
		},
	},
	webServer: {
		command: "python3 ../native/webgl2/serve.py --port 5034 --root ../.cache/graphics/wwwroot",
		url: "http://127.0.0.1:5034",
		reuseExistingServer: false,
	},
});
