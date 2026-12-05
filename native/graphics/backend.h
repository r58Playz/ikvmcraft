/* SPDX-License-Identifier: AGPL-3.0-or-later */
#ifndef TCM_GRAPHICS_BACKEND_H
#define TCM_GRAPHICS_BACKEND_H

#include <emscripten/html5_webgl.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Shared by GLFW and the static LWJGL/GLX/EGL symbol registry. The backend is
   fixed before the first context; a WebGL2 session never initializes wink. */
EMSCRIPTEN_WEBGL_CONTEXT_HANDLE gl_backend_webgl_create_context(const char *target, const EmscriptenWebGLContextAttributes *attributes);
EMSCRIPTEN_RESULT gl_backend_webgl_make_context_current(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context);
EMSCRIPTEN_RESULT gl_backend_webgl_destroy_context(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context);
void *gl_backend_get_proc_address(const char *name);
void gl_backend_set_context_profile(int core_profile, int forward_compatible);
void gl_backend_resize(int width, int height);
void gl_backend_present(void);
void gl_backend_present_interval(int interval);
int gl_backend_on_main(void);

#ifdef __cplusplus
}
#endif
#endif
