// What the natives of a coop build share (IkvmWasmCoop=true: the runtime's threads are JSPI coroutines on the browser's
// main thread; dotnet-runtime src/mono/mono/utils/mono-wasm-coop.c has the design).
#pragma once
#include <emscripten/threading.h>
#include <math.h>
#include <stdint.h>

// An operation JavaScript finishes later. It returns 1 if it is done already; if not, Coop.finish (op, result) wakes the caller.
typedef struct { volatile int32_t done, result; } CoopOp;

static inline int32_t
coop_wait (int done, CoopOp *op)
{
	while (!done && !op->done)
		emscripten_futex_wait (&op->done, 0, INFINITY);
	return op->result;
}

// Re-points the linker's global for a thread variable that is defined in another file at the running thread's copy
// (mono-wasm-coop.c COOP_TLS_GLOBAL)
#define COOP_TLS_GLOBAL(name) \
	__asm__ (".globaltype __tls_base, i32\n global.get __tls_base\n i32.const " #name "@TLSREL\n i32.add\n global.set " #name "@GOT@TLS\n")
