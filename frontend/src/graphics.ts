export type GraphicsBackend = "webgpu" | "webgl2";
export type GraphicsPreference = "auto" | GraphicsBackend;

/** The small part of WebGPU needed for a preflight; no device is allocated. */
export interface WebGpuAccess {
	requestAdapter(options: { powerPreference: "high-performance" }): Promise<object | null>;
}

type GraphicsErrorCode = "api-unavailable" | "adapter-unavailable" | "adapter-error" | "adapter-timeout" | "device-unavailable" | "backend-unavailable" | "webgl2-unavailable" | "webgl2-context-lost";
const webGpuAdvice = "Select WebGL2 (experimental) to use the native non-WebGPU renderer, or try an up-to-date WebGPU-capable browser with graphics acceleration enabled.";
const messages: Record<GraphicsErrorCode, string> = {
	"api-unavailable": `WebGPU is unavailable in this browser. ${webGpuAdvice}`,
	"adapter-unavailable": `No usable WebGPU adapter was found. ${webGpuAdvice}`,
	"adapter-error": `The browser could not complete the WebGPU adapter check. ${webGpuAdvice}`,
	"adapter-timeout": `The WebGPU adapter check timed out. ${webGpuAdvice}`,
	"device-unavailable": `The renderer could not create a WebGPU device. An available adapter alone does not guarantee the required features or limits. ${webGpuAdvice}`,
	"backend-unavailable": "Minecraft could not create a supported graphics backend. Open Runtime output for the native renderer errors. WebGL2 compatibility is experimental; not every Minecraft version or rendering mod is compatible.",
	"webgl2-unavailable": "WebGL2 is unavailable or the browser could not create a graphics context. Enable graphics acceleration, close other GPU-heavy tabs, and check graphics again. WebGL1 is not sufficient.",
	"webgl2-context-lost": "The browser lost the WebGL2 graphics context. Close this game window and launch again. Lowering the game resolution and render distance may help reduce graphics memory use.",
};

export class GraphicsCompatibilityError extends Error {
	constructor(readonly code: GraphicsErrorCode, options?: ErrorOptions) {
		super(messages[code], options);
		this.name = "GraphicsCompatibilityError";
	}
}

export function graphicsPreference(value: unknown): GraphicsPreference {
	return value === "webgpu" || value === "webgl2" ? value : "auto";
}

function browserWebGpu(): WebGpuAccess | undefined {
	return (globalThis.navigator as (Navigator & { gpu?: WebGpuAccess }) | undefined)?.gpu;
}

/** An adapter is only a preflight; the native WebGPU driver requests its device. */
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
	} finally { clearTimeout(timer); }
}

/** Probe a throwaway canvas, never the canvas the native runtime will own. */
export function requireWebGl2(createCanvas = () => document.createElement("canvas")): void {
	let context: WebGL2RenderingContext | null = null;
	try {
		context = createCanvas().getContext("webgl2", { alpha: false, antialias: false });
		if (!context || context.isContextLost()) throw new GraphicsCompatibilityError("webgl2-unavailable");
	} catch (cause) {
		if (cause instanceof GraphicsCompatibilityError) throw cause;
		throw new GraphicsCompatibilityError("webgl2-unavailable", { cause });
	} finally {
		// Do not accumulate live contexts each time the user changes preferences.
		context?.getExtension("WEBGL_lose_context")?.loseContext();
	}
}

/**
 * Forced WebGL2 NEVER reads navigator.gpu, even when that accessor throws.
 * The returned backend is passed into the native driver before Java starts.
 * Auto may fall back before context creation; changing an initialized runtime's
 * backend is intentionally not attempted in the same document.
 */
export async function requireGraphicsBackend(
	preference: GraphicsPreference,
	checks: { webgpu?: () => Promise<void>; webgl2?: () => void } = {},
): Promise<GraphicsBackend> {
	if (preference !== "webgl2") {
		try {
			await (checks.webgpu ?? requireWebGpuAdapter)();
			return "webgpu";
		} catch (error) { if (preference === "webgpu") throw error; }
	}
	(checks.webgl2 ?? requireWebGl2)();
	return "webgl2";
}

/** Minecraft catches WindowInitFailed itself; normal Java return is not success. */
export function graphicsFailureFromLog(text: string): GraphicsCompatibilityError | undefined {
	if (/(?:^|\n)\s*wink: navigator\.gpu is unavailable\b/i.test(text)) return new GraphicsCompatibilityError("api-unavailable");
	if (/(?:^|\n)\s*wink: no WebGPU adapter\b/i.test(text)) return new GraphicsCompatibilityError("adapter-unavailable");
	if (/(?:^|\n)\s*wink: requesting a WebGPU device failed\b/i.test(text)) return new GraphicsCompatibilityError("device-unavailable");
	if (/\[webgl2\] Failed to create a WebGL2 context/.test(text)) return new GraphicsCompatibilityError("webgl2-unavailable");
	if (/\[webgl2\] Graphics context lost/.test(text)) return new GraphicsCompatibilityError("webgl2-context-lost");
	if (/No supported graphics backend was found\./.test(text)) return new GraphicsCompatibilityError("backend-unavailable");
	return undefined;
}
