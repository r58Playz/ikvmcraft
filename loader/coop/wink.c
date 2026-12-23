// wink's waits for coop threads. libwink suspends its main-thread runner by JSPI imports of its own (04-library_wink.js), which
// the scheduler would not know about: these take their place and wait on a futex (wink.lib.js has the JavaScript half).
#include "coop.h"

extern int coop_wink_wait (double ms, CoopOp *op);
extern int coop_wink_acquire_device (CoopOp *op);
extern int coop_wink_yield_frame (int frames, CoopOp *op);

void
gex_wgpu_jspi_wait (void)
{
	CoopOp op = { 0, 0 };
	coop_wait (coop_wink_wait (-1, &op), &op);
}

void
wvk_js_wait (double ms)
{
	CoopOp op = { 0, 0 };
	coop_wait (coop_wink_wait (ms, &op), &op);
}

intptr_t
wink_js_acquire_device (void)
{
	CoopOp op = { 0, 0 };
	return coop_wait (coop_wink_acquire_device (&op), &op);
}

void
wink_js_yield_frame (int frames)
{
	CoopOp op = { 0, 0 };
	coop_wait (coop_wink_yield_frame (frames, &op), &op);
}

// this program's thread variables that a switch has to re-point, besides the runtime's; check-tls.py compares
void
mono_wasm_coop_app_tls (void)
{
	COOP_TLS_GLOBAL (_mesa_glapi_tls_Dispatch);
	COOP_TLS_GLOBAL (_mesa_glapi_tls_Context);
}
