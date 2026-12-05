/* SPDX-License-Identifier: AGPL-3.0-or-later */
#include "host.h"

#include <stddef.h>

EMSCRIPTEN_WEBGL_CONTEXT_HANDLE tcm_webgl2_create(const char *selector) {
    EmscriptenWebGLContextAttributes attributes;
    emscripten_webgl_init_context_attributes(&attributes);
    attributes.majorVersion = 2;
    attributes.minorVersion = 0;
    attributes.alpha = EM_FALSE;
    attributes.depth = EM_TRUE;
    attributes.stencil = EM_FALSE;
    attributes.antialias = EM_FALSE;
    attributes.preserveDrawingBuffer = EM_FALSE;
    attributes.enableExtensionsByDefault = EM_TRUE;
    /* A render worker must own its OffscreenCanvas. Do not silently proxy GL
       back to the browser thread or fall back to a WebGL 1 context. */
    attributes.proxyContextToMainThread = EMSCRIPTEN_WEBGL_CONTEXT_PROXY_DISALLOW;
    return emscripten_webgl_create_context(selector, &attributes);
}

EMSCRIPTEN_RESULT tcm_webgl2_make_current(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context) {
    return emscripten_webgl_make_context_current(context);
}

EMSCRIPTEN_RESULT tcm_webgl2_destroy(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context) {
    if (emscripten_webgl_get_current_context() == context) {
        EMSCRIPTEN_RESULT result = emscripten_webgl_make_context_current(0);
        if (result != EMSCRIPTEN_RESULT_SUCCESS) return result;
    }
    return emscripten_webgl_destroy_context(context);
}

void *tcm_webgl2_host_proc(const char *name) {
    if (!name || !*name || !emscripten_webgl_get_current_context()) return NULL;
    /* Raw GLES transport, not glXGetProcAddress/eglGetProcAddress. Using those
       would recurse when a desktop-GL driver is installed above this layer. */
    return emscripten_webgl_get_proc_address(name);
}
