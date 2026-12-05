/* SPDX-License-Identifier: AGPL-3.0-or-later */
#include "backend.h"

#include <emscripten.h>
#include <emscripten/console.h>
#include <emscripten/html5.h>
#include <emscripten/threading.h>
#include <stdlib.h>
#include <string.h>
#include "wink_emscripten_compat.h"

void set_getprocaddress(void *(*resolve)(const char *));
void initialize_gl4es(void);
void *tcm_glcompat_get_proc(const char *name);
void tcm_glcompat_flush(void);
void tcm_glcompat_set_profile(int core_profile, int forward_compatible);

static int backend; /* 1: wink/WebGPU, 2: desktop GL over WebGL2, -1: invalid */
static int initialized;
static int swap_interval = 1;
static EMSCRIPTEN_WEBGL_CONTEXT_HANDLE webgl_context;
static char canvas_selector[256];

static int selected_backend(void) {
    if (backend) return backend;
    const char *name = getenv("TCM_GRAPHICS_BACKEND");
    if (!name || !*name || !strcmp(name, "webgpu")) backend = 1;
    else if (!strcmp(name, "webgl2")) backend = 2;
    else {
        emscripten_console_error("[graphics] Invalid TCM_GRAPHICS_BACKEND; expected webgpu or webgl2");
        backend = -1;
    }
    return backend;
}

/* Raw GLES transport only. Never call GLFW/EGL/GLX here: they resolve desktop
   functions above this layer and would recurse back into the wrapper. */
static void *host_proc(const char *name) {
    return name && *name ? emscripten_webgl_get_proc_address(name) : NULL;
}

void gl_backend_set_context_profile(int core_profile, int forward_compatible) {
    if (selected_backend() == 2) tcm_glcompat_set_profile(core_profile, forward_compatible);
}

int gl_backend_on_main(void) {
    /* Both backends keep browser objects on main. WebGL's Emscripten command
       proxy works from a managed render pthread without canvas transfer, JSPI,
       or blocking the browser event loop. */
    return 1;
}

EMSCRIPTEN_WEBGL_CONTEXT_HANDLE gl_backend_webgl_create_context(const char *target, const EmscriptenWebGLContextAttributes *requested) {
    if (selected_backend() == 1) {
        wink_set_next_init_flags(WINK_INIT_GL_ON_MAIN_THREAD);
        EMSCRIPTEN_WEBGL_CONTEXT_HANDLE result = wink_webgl_create_context(target, requested);
        if (result) emscripten_console_log("[graphics] WebGPU / Mesa-wink");
        return result;
    }
    if (backend != 2 || !target || strlen(target) >= sizeof(canvas_selector)) return 0;
    if (requested->majorVersion > 3 || (requested->majorVersion == 3 && requested->minorVersion > 3)) {
        emscripten_console_warn("[webgl2] Requested desktop GL version exceeds the experimental 3.3 interface");
        return 0;
    }
    /* The compatibility driver's state is single-context. Do not pretend to
       support independent shared contexts that would corrupt that state. */
    if (webgl_context) {
        emscripten_console_error("[webgl2] Multiple graphics contexts are not supported");
        return 0;
    }
    EmscriptenWebGLContextAttributes attributes;
    emscripten_webgl_init_context_attributes(&attributes);
    attributes.majorVersion = 2;
    attributes.minorVersion = 0;
    attributes.alpha = EM_FALSE; /* Desktop windows composite opaque. */
    attributes.depth = requested->depth;
    attributes.stencil = requested->stencil;
    attributes.antialias = EM_FALSE;
    attributes.enableExtensionsByDefault = EM_TRUE;
    attributes.explicitSwapControl = EM_TRUE;
    attributes.renderViaOffscreenBackBuffer = EM_TRUE;
    attributes.proxyContextToMainThread = EMSCRIPTEN_WEBGL_CONTEXT_PROXY_ALWAYS;
    attributes.preserveDrawingBuffer = EM_TRUE;
    webgl_context = emscripten_webgl_create_context(target, &attributes);
    if (!webgl_context) {
        emscripten_console_error("[webgl2] Failed to create a WebGL2 context");
        return 0;
    }
    strcpy(canvas_selector, target);
    emscripten_console_log("[graphics] WebGL2 / native desktop-GL compatibility (experimental)");
    return webgl_context;
}

EMSCRIPTEN_RESULT gl_backend_webgl_make_context_current(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context) {
    if (selected_backend() == 1) return wink_webgl_make_context_current(context);
    if (backend != 2) return EMSCRIPTEN_RESULT_FAILED;
    EMSCRIPTEN_RESULT result = emscripten_webgl_make_context_current(context);
    if (result == EMSCRIPTEN_RESULT_SUCCESS && context && !initialized) {
        setenv("LIBGL_ES", "3", 1);
        setenv("LIBGL_GL", "33", 1);
        setenv("LIBGL_NOBANNER", "1", 1);
        set_getprocaddress(host_proc);
        initialize_gl4es();
        initialized = 1;
    }
    return result;
}

EMSCRIPTEN_RESULT gl_backend_webgl_destroy_context(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context) {
    if (selected_backend() == 1) return wink_webgl_destroy_context(context);
    if (backend != 2) return EMSCRIPTEN_RESULT_FAILED;
    if (context != webgl_context) return EMSCRIPTEN_RESULT_INVALID_TARGET;
    if (emscripten_webgl_get_current_context() == context) emscripten_webgl_make_context_current(0);
    /* Emscripten 6.0.x's dynamically generated context-handle JS aliases do
       not reliably retain their proxy annotation when OffscreenCanvas and the
       offscreen FBO transport are both linked. This context is main-owned;
       explicitly dispatch destruction there instead of touching worker GLctx. */
    EMSCRIPTEN_RESULT result = emscripten_sync_run_in_main_runtime_thread(
        EM_FUNC_SIG_II, emscripten_webgl_destroy_context, context);
    if (result == EMSCRIPTEN_RESULT_SUCCESS) webgl_context = 0;
    return result;
}

void *gl_backend_get_proc_address(const char *name) {
    if (!name || !*name) return NULL;
    if (selected_backend() == 1) return wink_get_proc_address(name);
    return backend == 2 ? tcm_glcompat_get_proc(name) : NULL;
}

void gl_backend_resize(int width, int height) {
    if (selected_backend() == 1) wink_resize(width, height);
    else if (backend == 2 && webgl_context && width > 0 && height > 0)
        emscripten_set_canvas_element_size(canvas_selector, width, height);
}

void gl_backend_present_interval(int interval) {
    if (selected_backend() == 1) wink_set_swap_interval(interval == 0 ? WINK_SWAP_UNPACED : interval);
    else swap_interval = abs(interval);
}

void gl_backend_present(void) {
    if (selected_backend() == 1) {
        wink_present();
        return;
    }
    if (backend != 2 || !webgl_context) return;
    tcm_glcompat_flush();
    if (emscripten_webgl_commit_frame() != EMSCRIPTEN_RESULT_SUCCESS)
        emscripten_console_error("[webgl2] Failed to present the graphics frame");
    /* Pacing on the managed render worker needs no suspended Wasm export. The
       game's own frame limiter still applies. Never sleep on the browser UI. */
    if (!emscripten_is_main_browser_thread()) emscripten_thread_sleep(swap_interval ? 16.0 * swap_interval : 1.0);
}

void *glXGetProcAddress(const char *name) { return gl_backend_get_proc_address(name); }
void *glXGetProcAddressARB(const char *name) { return gl_backend_get_proc_address(name); }
void *eglGetProcAddress(const char *name) { return gl_backend_get_proc_address(name); }
