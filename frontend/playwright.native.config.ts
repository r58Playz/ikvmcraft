import { defineConfig } from "@playwright/test";

export default defineConfig({
	testDir: "./native-tests",
	outputDir: "./native-test-results",
	workers: 1,
	timeout: 45_000,
	expect: { timeout: 30_000 },
	reporter: process.env.CI
		? [["list"], ["github"], ["json", { outputFile: "native-test-results/results.json" }]]
		: "list",
	use: {
		baseURL: "http://127.0.0.1:5032",
		trace: "retain-on-failure",
		launchOptions: {
			executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
			// Real WebGL rasterization via software GL; no mocked getContext,
			// draw calls, pixel data, or native runtime. Not a hardware benchmark.
			args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-features=WebGPU"],
		},
	},
	webServer: {
		command: "python3 ../native/webgl2/serve.py --root ../.cache/native-webgl2/wwwroot",
		url: "http://127.0.0.1:5032",
		reuseExistingServer: false,
	},
});
