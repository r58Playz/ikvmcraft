/**
 * Code compiled ahead of time for this build of the app (build-code.py), or in an earlier session of the game: which there is for a start, and its module.
 * images/code.json lists it. The runtime reads UNIT.bin, which says what is in the module, and uses a method's code in place of compiling it.
 */

interface Made {
	unit: string;
	app: string; // the main module it was made with: its addresses are in the code
	game?: string; // the game image it is for (IKVM_GAME_IMAGE)
}

let index: Promise<Made[]> | undefined;

/** Asks which there are; early, as the start would wait for the answer. */
export const listCode = (): Promise<Made[]> =>
	(index ??= fetch("/images/code.json").then(
		(r) => (r.ok && r.headers.get("Content-Type")?.includes("json") ? r.json() : []),
		() => []
	));

/** The one for this build and game image, for MONO_WASM_JIT_CODE_IMAGE_FILE. */
export async function codeFor(app: string, game: string | undefined): Promise<string | undefined> {
	const ours = (await listCode()).filter((x) => x.app === app);
	const unit = (ours.find((x) => x.game && x.game === game) ?? ours.find((x) => !x.game))?.unit;
	return unit && `/code/${unit}.bin`;
}

/** One module whose bytes never change (dotnet-runtime-jit's wjharness/codeunit). The runtime takes it from here and gives it to every worker. The browser
 * keeps the optimized code of a module on disk only if it was compiled straight from a response that it can keep, under the same URL. */
export function compileUnit(file: string) {
	const name = file.match(/([^/]+\.[0-9a-f]{12})\.bin$/)?.[1];
	if (!name) return; // the bodies one by one, which the runtime makes modules of
	const page = globalThis as any;
	const t = performance.now();
	page.__monoCodeUnit = WebAssembly.compileStreaming(fetch(`/images/${name}.wasm`)).then(
		(m) => {
			console.log(`[code unit] ${name} compiled in ${(performance.now() - t).toFixed(0)} ms`);
			return (page.__monoCodeUnit = m);
		},
		(e) => {
			console.warn(`[code unit] ${name}: ${e}`); // the runtime then compiles these methods itself
			return (page.__monoCodeUnit = undefined);
		}
	);
}
