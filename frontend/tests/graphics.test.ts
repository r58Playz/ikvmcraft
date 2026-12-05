import { afterEach, describe, expect, it, vi } from "vitest";
import { GraphicsCompatibilityError, graphicsFailureFromLog, requireWebGpuAdapter, requireGraphicsBackend, requireWebGl2, type WebGpuAccess } from "../src/graphics";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("WebGPU adapter preflight", () => {
	it("rejects an absent API even if the gpu property exists", async () => {
		vi.stubGlobal("navigator", { gpu: undefined });
		await expect(requireWebGpuAdapter()).rejects.toMatchObject({ name: "GraphicsCompatibilityError", code: "api-unavailable" });
	});

	it("handles a missing navigator without throwing a ReferenceError", async () => {
		vi.stubGlobal("navigator", undefined);
		await expect(requireWebGpuAdapter()).rejects.toMatchObject({ code: "api-unavailable" });
	});

	it("rejects an API without requestAdapter", async () => {
		await expect(requireWebGpuAdapter({} as WebGpuAccess)).rejects.toMatchObject({ code: "api-unavailable" });
	});

	it("matches wink's high-performance hint and rejects a null adapter", async () => {
		const requestAdapter = vi.fn().mockResolvedValue(null);
		await expect(requireWebGpuAdapter({ requestAdapter })).rejects.toMatchObject({ code: "adapter-unavailable" });
		expect(requestAdapter).toHaveBeenCalledExactlyOnceWith({ powerPreference: "high-performance" });
	});

	it("does not allocate or consume a WebGPU device when an adapter exists", async () => {
		const requestDevice = vi.fn();
		const requestAdapter = vi.fn().mockResolvedValue({ requestDevice });
		await expect(requireWebGpuAdapter({ requestAdapter })).resolves.toBeUndefined();
		expect(requestAdapter).toHaveBeenCalledOnce();
		expect(requestDevice).not.toHaveBeenCalled();
	});

	it.each(["reject", "throw"])("distinguishes a request that %ss from an unavailable adapter", async mode => {
		const cause = new Error("Browser GPU process error");
		const requestAdapter = vi.fn(() => { if (mode === "throw") throw cause; return Promise.reject(cause); });
		await expect(requireWebGpuAdapter({ requestAdapter })).rejects.toMatchObject({ code: "adapter-error", cause });
	});

	it("times out an unresponsive request and ignores a late resolution", async () => {
		vi.useFakeTimers();
		let resolve!: (adapter: object) => void;
		const requestAdapter = vi.fn(() => new Promise<object>(done => { resolve = done; }));
		const result = expect(requireWebGpuAdapter({ requestAdapter }, 25)).rejects.toMatchObject({ code: "adapter-timeout" });
		await vi.advanceTimersByTimeAsync(25);
		await result;
		expect(vi.getTimerCount()).toBe(0);
		resolve({});
		await Promise.resolve();
		expect(vi.getTimerCount()).toBe(0);
	});

	it.each(["available", "null", "rejected"])("clears its timeout when the request is %s", async outcome => {
		vi.useFakeTimers();
		const requestAdapter = vi.fn(() => outcome === "rejected" ? Promise.reject(new Error("GPU unavailable")) : Promise.resolve(outcome === "available" ? {} : null));
		await requireWebGpuAdapter({ requestAdapter }).catch(() => {});
		expect(vi.getTimerCount()).toBe(0);
	});

	it("probes again on retry rather than permanently caching a failure", async () => {
		const requestAdapter = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({});
		await expect(requireWebGpuAdapter({ requestAdapter })).rejects.toBeInstanceOf(GraphicsCompatibilityError);
		await expect(requireWebGpuAdapter({ requestAdapter })).resolves.toBeUndefined();
		expect(requestAdapter).toHaveBeenCalledTimes(2);
	});
});

describe("caught native graphics failures", () => {
	it.each([
		["wink: navigator.gpu is unavailable", "api-unavailable"],
		["wink: no WebGPU adapter", "adapter-unavailable"],
		["wink: no WebGPU adapter or device", "adapter-unavailable"],
		["wink: requesting a WebGPU device failed: OperationError: required limits", "device-unavailable"],
		["com.mojang.blaze3d.platform.Window$WindowInitFailed: No supported graphics backend was found.", "backend-unavailable"],
	])("recognizes %s", (message, code) => {
		expect(graphicsFailureFromLog(message)).toMatchObject({ name: "GraphicsCompatibilityError", code });
	});

	it("keeps the precise missing-adapter diagnosis from a complete multi-line tail", () => {
		const tail = [
			"wink: no WebGPU adapter", "wink: no WebGPU adapter or device",
			"Failed to create backend OpenGL: GLFW_ERROR: 0x10008",
			"Failed to create backend Vulkan: Vulkan loader library is missing",
			"Window$WindowInitFailed: No supported graphics backend was found.",
			"Exited", "Failed to fetch user properties: 401",
		].join("\r\n");
		expect(graphicsFailureFromLog(tail)?.code).toBe("adapter-unavailable");
	});

	it.each([
		"Vulkan loader library is missing",
		"Failed to create backend Vulkan",
		"libGLX.so.0: cannot open shared object file",
		"OSHI: No udev library found",
		"[IKVM] loading com.mojang.blaze3d.platform.Window$WindowInitFailed",
		"[IKVM] loading net.minecraft.client.gui.screens.OutOfMemoryScreen",
		"Failed to fetch user properties: 401",
		"Exited",
		"[IKVM] constant string: wink: no WebGPU adapter",
	])("does not mistake a warning, class name or auth error for graphics failure: %s", message => {
		expect(graphicsFailureFromLog(message)).toBeUndefined();
	});

	it("offers the genuine experimental alternative without blaming IKVM or batteries", () => {
		const message = new GraphicsCompatibilityError("adapter-unavailable").message;
		expect(message).toContain("WebGL2 (experimental)");
		expect(message).not.toMatch(/sign.in|IKVM|battery|There is no WebGL fallback/i);
	});
});


describe("native graphics backend selection", () => {
	it("forced WebGL2 never even reads navigator.gpu", async () => {
		const readGpu = vi.fn(() => { throw new Error("WebGPU is forbidden"); });
		vi.stubGlobal("navigator", Object.defineProperty({}, "gpu", { get: readGpu }));
		const webgl2 = vi.fn();
		await expect(requireGraphicsBackend("webgl2", { webgl2 })).resolves.toBe("webgl2");
		expect(webgl2).toHaveBeenCalledOnce();
		expect(readGpu).not.toHaveBeenCalled();
	});
	it("auto keeps the existing WebGPU path when a usable adapter exists", async () => {
		const webgpu = vi.fn().mockResolvedValue(undefined), webgl2 = vi.fn();
		await expect(requireGraphicsBackend("auto", { webgpu, webgl2 })).resolves.toBe("webgpu");
		expect(webgl2).not.toHaveBeenCalled();
	});
	it.each(["api-unavailable", "adapter-unavailable", "adapter-error", "adapter-timeout"] as const)("auto falls back before runtime initialization after %s", async code => {
		const webgpu = vi.fn().mockRejectedValue(new GraphicsCompatibilityError(code)), webgl2 = vi.fn();
		await expect(requireGraphicsBackend("auto", { webgpu, webgl2 })).resolves.toBe("webgl2");
		expect(webgl2).toHaveBeenCalledOnce();
	});
	it("forced WebGPU does not silently change backends", async () => {
		const webgpu = vi.fn().mockRejectedValue(new GraphicsCompatibilityError("adapter-unavailable")), webgl2 = vi.fn();
		await expect(requireGraphicsBackend("webgpu", { webgpu, webgl2 })).rejects.toMatchObject({ code: "adapter-unavailable" });
		expect(webgl2).not.toHaveBeenCalled();
	});
	it("requires a real WebGL2 context and releases its probe", () => {
		const loseContext = vi.fn();
		const getContext = vi.fn(() => ({ isContextLost: () => false, getExtension: () => ({ loseContext }) }));
		requireWebGl2(() => ({ getContext }) as unknown as HTMLCanvasElement);
		expect(getContext).toHaveBeenCalledExactlyOnceWith("webgl2", { alpha: false, antialias: false });
		expect(loseContext).toHaveBeenCalledOnce();
	});
	it.each([null, { isContextLost: () => true, getExtension: () => null }])("rejects an unavailable/lost WebGL2 context", context => {
		expect(() => requireWebGl2(() => ({ getContext: () => context }) as unknown as HTMLCanvasElement)).toThrow(new GraphicsCompatibilityError("webgl2-unavailable"));
	});
	it("classifies native WebGL2 context loss and initialization failure", () => {
		expect(graphicsFailureFromLog("[webgl2] Failed to create a WebGL2 context")?.code).toBe("webgl2-unavailable");
		expect(graphicsFailureFromLog("[webgl2] Graphics context lost")?.code).toBe("webgl2-context-lost");
	});
});
