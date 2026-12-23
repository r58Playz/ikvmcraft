// How the runtime is started. The page does, and so does a build, to make code ahead of time (prebuild/compile.mjs): code made under other MONO_*
// settings than a start has is not used by it (mono's mini-wasm-codeimage.inc), so what both need is here. No imports: Node reads this as it is.

export const runtimeOptions = [
	// accept smaller traces earlier
	`--jiterpreter-minimum-trace-value=${10}`,
	`--jiterpreter-minimum-trace-hit-count=${1000}`,
	`--jiterpreter-back-branch-boost=${980}`, // make sure this is below trace hit count
	`--jiterpreter-minimum-distance-between-traces=${3}`,
	`--jiterpreter-trace-monitoring-period=${500}`,
	`--jiterpreter-trace-monitoring-max-average-penalty=${75}`,

	// increase jit function limits
	`--jiterpreter-wasm-bytes-limit=${64 * 1024 * 1024}`,
	`--jiterpreter-max-module-size=${64 * 1024 - 1}`,
	`--jiterpreter-table-size=${128 * 1024}`,
	// Sizes the 36 interp-entry tables (jiterpreter-support.ts interp_entry_table_size): 7,424 entries at 4096. Since the
	// lazy entry slots (R506) a 26.4.1 session asks for ~100 of them (2026-12-21, fullest bucket 29), and every entry
	// reserved costs ~16 B of V8 heap in EVERY worker; 65536 reserved 118,784. Overflow is graceful (the C entry).
	`--jiterpreter-aot-table-size=${4 * 1024}`,

	//`--jiterpreter-stats-enabled`,
	//`--jiterpreter-count-bailouts`,
	//`--jiterpreter-estimate-heat`,

	//`--jiterpreter-direct-jit-calls=false`,

	//`--no-jiterpreter-jit-call-enabled`,
	//`--no-jiterpreter-interp-entry-enabled`,

	//`--no-jiterpreter-traces-enabled`,
];

export const environment: Record<string, string> = {
	GEX_WGSL_CACHE: "0",
	MONO_SLEEP_ABORT_LIMIT: "20000",
	// major=marksweep-conc (one concurrent-mark worker thread, not mono_cpu_limit of them): fewer pthreads, each a
	// whole worker isolate; no GC cost measured (2026-12-21, in game 0.9-1.0% stopped either way, n=2 a side)
	MONO_GC_PARAMS:
		"nursery-size=128m,tlab-size=64k,max-heap-size=3000m,default-allowance-ratio=2.0,major=marksweep-conc,minor=simple-par",
	//MONO_GC_DEBUG: "binary-protocol=/gcproto:64m",
	//MONO_GC_DEBUG: "print-pinning,print-gchandles",

	//IKVM_TRACE_LOADCLASS: "1",
	//IKVM_TRACE_DEFINE: "1",
	//IKVM_TRACE_VERIFYLOADS: "1",
	//IKVM_VERIFY_LOADS: "shadow",
	//IKVM_TRACE_RESOLUTION_ERRORS: "1",
	//IKVM_FROMCLASS_TRACE: "1",
	//IKVM_UNSAFE_OFFSET_TRACE: "1",
	IKVM_LAZY_CLASS_LOADING: "1",
	IKVM_LAZY_INPLACE: "1",
	IKVM_LAZY_SIG: "1",

	MONO_LOG_LEVEL: "debug",
	MONO_LOG_MASK: "gc",
	//MONO_LOG_MASK: "aot",
};

/** MONO_WASM_JIT_<name>. */
export const wasmJit: Record<string, number | string> = {
	raise_nogc: 1,

	/* Diagnostics. All default 0 in the runtime too; listed so a harness can flip them by name
	 * without having to know the env-var spelling. */
	stats: 0,
	verbose: 0,
	entrycensus: 0,
	profile_fast: 0,
	arity: 0,
	storeguard: 0,
	// objguard additionally gates the interp-boundary type-confusion diagnostics (WASM_JIT_BADREF_ARG
	// and mono_interp_isinst's probe) AND the caller-attribution store they read -- so turning it on
	// adds a `local.get; i32.const; i32.store` to every residual and delegate site in every module.
	// A debugging knob, not a measurement one; keep it 0 in any arm.
	objguard: 0,
	missedref: 0,
	refverify: 0,
};

export const jitVariable = (name: string) => `MONO_WASM_JIT_${name.toUpperCase()}`;
