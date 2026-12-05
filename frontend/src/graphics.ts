/** The small part of WebGPU needed for a preflight; no runtime/GPU device is loaded here. */
export interface WebGpuAccess {
	requestAdapter(options: { powerPreference: "high-performance" }): Promise<object | null>;
}

type GraphicsErrorCode = "api-unavailable" | "adapter-unavailable" | "adapter-error" | "adapter-timeout" | "device-unavailable" | "backend-unavailable";

const rendererRequirement = "TCMCraft’s OpenGL renderer runs over WebGPU. There is no WebGL fallback, including for older Minecraft versions.";
const browserAdvice = "Try an up-to-date WebGPU-capable browser with graphics acceleration enabled. Until a browser can provide an adapter, this build cannot run on that browser/device combination.";
const messages: Record<GraphicsErrorCode, string> = {
	"api-unavailable": `WebGPU is unavailable in this browser. ${rendererRequirement} ${browserAdvice}`,
	"adapter-unavailable": `No usable WebGPU adapter was found. The browser exposes WebGPU, but cannot provide a graphics adapter. ${rendererRequirement} ${browserAdvice}`,
	"adapter-error": `The browser could not complete the WebGPU adapter check. ${rendererRequirement} Close other GPU-heavy tabs and check graphics again, or try another WebGPU-capable browser.`,
	"adapter-timeout": `The WebGPU adapter check timed out. Close other GPU-heavy tabs and check graphics again. ${rendererRequirement}`,
	"device-unavailable": `The renderer could not create a WebGPU device. An available adapter alone does not guarantee the renderer’s required features or limits. ${rendererRequirement} ${browserAdvice}`,
	"backend-unavailable": `Minecraft could not create a supported graphics backend. ${rendererRequirement} Open Runtime output for the backend errors. ${browserAdvice}`,
};

export class GraphicsCompatibilityError extends Error {
	constructor(readonly code: GraphicsErrorCode, options?: ErrorOptions) {
		super(messages[code], options);
		this.name = "GraphicsCompatibilityError";
	}
}

function browserWebGpu(): WebGpuAccess | undefined {
	return (globalThis.navigator as (Navigator & { gpu?: WebGpuAccess }) | undefined)?.gpu;
}

/**
 * Checking only `"gpu" in navigator` lets browsers with a disabled/blocklisted
 * GPU spend minutes loading Java before wink fails. Match wink's adapter hint
 * (library_wink.js), but do not consume a device or claim gameplay is validated:
 * the native renderer still requests its own device with its required limits.
 * Re-run in the game popup even if the launcher's check succeeded.
 */
export async function requireWebGpuAdapter(gpu: WebGpuAccess | undefined = browserWebGpu(), timeoutMs = 10000): Promise<void> {
	if (!gpu || typeof gpu.requestAdapter !== "function") throw new GraphicsCompatibilityError("api-unavailable");
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const adapter = await Promise.race([
			gpu.requestAdapter({ powerPreference: "high-performance" }),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new GraphicsCompatibilityError("adapter-timeout")), timeoutMs);
			}),
		]);
		if (!adapter) throw new GraphicsCompatibilityError("adapter-unavailable");
	} catch (cause) {
		if (cause instanceof GraphicsCompatibilityError) throw cause;
		throw new GraphicsCompatibilityError("adapter-error", { cause });
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Minecraft catches WindowInitFailed and returns normally, so Run resolving is
 * not proof of a successful session. Recognize only decisive renderer messages,
 * not optional Vulkan/OSHI warnings, loaded exception classes, or auth 401s.
 */
export function graphicsFailureFromLog(text: string): GraphicsCompatibilityError | undefined {
	if (/(?:^|\n)\s*wink: navigator\.gpu is unavailable\b/i.test(text)) return new GraphicsCompatibilityError("api-unavailable");
	if (/(?:^|\n)\s*wink: no WebGPU adapter\b/i.test(text)) return new GraphicsCompatibilityError("adapter-unavailable");
	if (/(?:^|\n)\s*wink: requesting a WebGPU device failed\b/i.test(text)) return new GraphicsCompatibilityError("device-unavailable");
	if (/No supported graphics backend was found\./.test(text)) return new GraphicsCompatibilityError("backend-unavailable");
	return undefined;
}
