/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* Negative test boundary only: any attempt to call the WebGPU backend aborts.
   The shipping runtime always links real wink, never these functions. */
#include "wink_emscripten_compat.h"
#include <stdlib.h>
#define UNEXPECTED() abort()
void wink_set_next_init_flags(unsigned flags) { UNEXPECTED(); }
EMSCRIPTEN_WEBGL_CONTEXT_HANDLE wink_webgl_create_context(const char *target, const EmscriptenWebGLContextAttributes *attrs) { UNEXPECTED(); }
EMSCRIPTEN_RESULT wink_webgl_make_context_current(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx) { UNEXPECTED(); }
EMSCRIPTEN_RESULT wink_webgl_destroy_context(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE ctx) { UNEXPECTED(); }
void *wink_get_proc_address(const char *name) { UNEXPECTED(); }
void wink_resize(int width, int height) { UNEXPECTED(); }
void wink_present(void) { UNEXPECTED(); }
void wink_set_swap_interval(int interval) { UNEXPECTED(); }
