/* SPDX-License-Identifier: AGPL-3.0-or-later */
#ifndef TCM_WEBGL2_HOST_H
#define TCM_WEBGL2_HOST_H

#include <emscripten/html5_webgl.h>

/*
 * Browser-facing GLES 3 / WebGL 2 transport only. This is deliberately NOT a
 * desktop OpenGL implementation, a replacement for wink, or a playable backend.
 * It must not be selected by Runner until a desktop-GL compatibility driver
 * exists and has passed the separate Minecraft/mod validation gates.
 */
EMSCRIPTEN_WEBGL_CONTEXT_HANDLE tcm_webgl2_create(const char *selector);
EMSCRIPTEN_RESULT tcm_webgl2_make_current(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context);
EMSCRIPTEN_RESULT tcm_webgl2_destroy(EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context);
void *tcm_webgl2_host_proc(const char *name);

#endif
