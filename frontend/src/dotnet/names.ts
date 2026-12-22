// The names of the main module's functions, which it is published without (split-resources.py --strip-names): a quarter of it, and
// only a stack trace shows them. When the game has crashed they are fetched, and the traces printed so far are printed again with them.
import { mainUrl } from "./maincode";

// a frame V8 has no name for: "at dotnet.native.wasm (URL)", the module's name alone. With one it is "at dotnet.native.wasm.NAME (URL)"
const FRAME = /\bat (?:dotnet\.native\.wasm \()?(wasm:\/\/wasm\/dotnet\.native\.wasm-[0-9a-f]+:wasm-function\[(\d+)\]:0x[0-9a-f]+)\)?/g;
// what a wasm trap or an abort of the runtime prints; a Java crash reaches crashed() by itself
const CRASH = /RuntimeError: |\bAborted\(|MONO_WASM: forcing abort/;
const KEPT = 50;
const AFTER_MS = 1000; // the other threads' traces

const traces: string[] = [];
let pending = 0;

/** A line of the console: traces are kept until there is a crash to explain. */
export function noteLine(line: string) {
	const crash = CRASH.test(line);
	if (!crash && !line.includes("wasm-function[")) return;
	if (line.search(FRAME) >= 0) {
		traces.push(line);
		if (traces.length > KEPT) traces.shift();
	}
	if (crash) crashed();
}

/** The game has crashed. */
export function crashed() {
	pending ||= window.setTimeout(async () => {
		try {
			await printNamed(traces.splice(0));
		} catch (e) {
			console.warn("[names] the functions' names cannot be read", e);
		}
		pending = 0;
	}, AFTER_MS);
}

async function printNamed(lines: string[]) {
	const wanted = new Set<number>();
	for (const line of lines) for (const [, , index] of line.matchAll(FRAME)) wanted.add(+index);
	if (!wanted.size) return;
	const names = await readNames(wanted);
	for (const line of lines)
		console.error("[names] " + line.replace(FRAME, (_, frame, index) => `at ${names.get(+index) ?? "?"} (${frame})`));
}

/** The file is the function names of a wasm name section: how many, then for each its index, its length and it, numbers as LEB128. */
async function readNames(wanted: Set<number>): Promise<Map<number, string>> {
	const response = await fetch(mainUrl().replace(/\.wasm$/, ".names"));
	if (!response.ok || !response.body || response.headers.get("Content-Type")?.includes("text/html"))
		throw new Error(`${response.url}: ${response.status}`);
	const data = new Uint8Array(await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
	const text = new TextDecoder();
	const names = new Map<number, string>();
	let at = 0;
	const number = () => {
		let value = 0;
		for (let shift = 0; ; shift += 7) {
			const byte = data[at++];
			value |= (byte & 127) << shift;
			if (byte < 128) return value;
		}
	};
	for (let left = number(); left > 0 && names.size < wanted.size; left--) {
		const index = number();
		const length = number();
		if (wanted.has(index)) names.set(index, text.decode(data.subarray(at, at + length)));
		at += length;
	}
	return names;
}
