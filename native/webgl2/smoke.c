/* SPDX-License-Identifier: AGPL-3.0-or-later */
/* This is a desktop OpenGL compatibility test, NOT a Minecraft runtime. */
#include "host.h"

#include <GL/gl.h>
#include <emscripten.h>
#include <emscripten/threading.h>
#include <gl4esinit.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define PROCEDURES(X) \
    X(void, glViewport, (GLint, GLint, GLsizei, GLsizei)) \
    X(void, glClearColor, (GLfloat, GLfloat, GLfloat, GLfloat)) \
    X(void, glClear, (GLbitfield)) \
    X(void, glMatrixMode, (GLenum)) \
    X(void, glLoadIdentity, (void)) \
    X(void, glBegin, (GLenum)) \
    X(void, glEnd, (void)) \
    X(void, glColor3f, (GLfloat, GLfloat, GLfloat)) \
    X(void, glVertex2f, (GLfloat, GLfloat)) \
    X(void, glReadPixels, (GLint, GLint, GLsizei, GLsizei, GLenum, GLenum, void *)) \
    X(void, glFinish, (void)) \
    X(GLenum, glGetError, (void)) \
    X(const GLubyte *, glGetString, (GLenum)) \
    X(GLuint, glCreateShader, (GLenum)) \
    X(void, glShaderSource, (GLuint, GLsizei, const GLchar *const *, const GLint *)) \
    X(void, glCompileShader, (GLuint)) \
    X(void, glGetShaderiv, (GLuint, GLenum, GLint *)) \
    X(void, glGetShaderInfoLog, (GLuint, GLsizei, GLsizei *, GLchar *)) \
    X(GLuint, glCreateProgram, (void)) \
    X(void, glAttachShader, (GLuint, GLuint)) \
    X(void, glBindAttribLocation, (GLuint, GLuint, const GLchar *)) \
    X(void, glLinkProgram, (GLuint)) \
    X(void, glGetProgramiv, (GLuint, GLenum, GLint *)) \
    X(void, glGetProgramInfoLog, (GLuint, GLsizei, GLsizei *, GLchar *)) \
    X(void, glUseProgram, (GLuint)) \
    X(void, glGenBuffers, (GLsizei, GLuint *)) \
    X(void, glBindBuffer, (GLenum, GLuint)) \
    X(void, glBufferData, (GLenum, GLsizeiptr, const void *, GLenum)) \
    X(void, glEnableVertexAttribArray, (GLuint)) \
    X(void, glVertexAttribPointer, (GLuint, GLint, GLenum, GLboolean, GLsizei, const void *)) \
    X(void, glDrawArrays, (GLenum, GLint, GLsizei)) \
    X(void, glDisableVertexAttribArray, (GLuint)) \
    X(void, glDeleteBuffers, (GLsizei, const GLuint *)) \
    X(void, glDeleteShader, (GLuint)) \
    X(void, glDeleteProgram, (GLuint))

#define DECLARE(ret, name, args) static ret (*desktop_##name) args;
PROCEDURES(DECLARE)
#undef DECLARE

static EMSCRIPTEN_WEBGL_CONTEXT_HANDLE context;

EM_JS(int, forbidden_gpu_accesses, (void), {
    return globalThis.__gpuAccesses || 0;
});

EM_JS(int, worker_gpu_guard_installed, (void), {
    return globalThis.__workerGpuGuardInstalled === true;
});

static void fail(const char *reason) {
    fprintf(stderr, "TCM_WEBGL2_FAIL %s\n", reason);
    if (context > 0) tcm_webgl2_destroy(context);
    exit(1);
}

static void dimensions(int *width, int *height) {
    if (emscripten_webgl_get_drawing_buffer_size(context, width, height) != EMSCRIPTEN_RESULT_SUCCESS)
        fail("Cannot read the native drawing-buffer size");
}

static void no_error(const char *stage) {
    GLenum error = desktop_glGetError();
    if (error != GL_NO_ERROR) {
        fprintf(stderr, "OpenGL error 0x%x during %s\n", error, stage);
        fail(stage);
    }
}

static void expect_pixel(int x, int y, int r, int g, int b, const char *stage) {
    GLubyte rgba[4] = {0};
    desktop_glReadPixels(x, y, 1, 1, GL_RGBA, GL_UNSIGNED_BYTE, rgba);
    no_error(stage);
    printf("TCM_WEBGL2_PIXEL %s %u %u %u %u\n", stage, rgba[0], rgba[1], rgba[2], rgba[3]);
    if (abs((int)rgba[0] - r) > 2 || abs((int)rgba[1] - g) > 2 ||
        abs((int)rgba[2] - b) > 2 || rgba[3] < 253)
        fail(stage);
}

static GLuint shader(GLenum kind, const char *source) {
    GLuint id = desktop_glCreateShader(kind);
    desktop_glShaderSource(id, 1, &source, NULL);
    desktop_glCompileShader(id);
    GLint compiled = 0;
    desktop_glGetShaderiv(id, GL_COMPILE_STATUS, &compiled);
    if (!compiled) {
        char log[4096] = {0};
        desktop_glGetShaderInfoLog(id, sizeof(log), NULL, log);
        fprintf(stderr, "Shader compilation: %s\n", log);
        fail("The desktop GLSL shader did not compile through the compatibility driver");
    }
    return id;
}

int main(void) {
    /* This raw transport must never resolve without a current context. */
    if (tcm_webgl2_host_proc("glClear")) fail("Host dispatch resolved without a current context");
    context = tcm_webgl2_create("#canvas");
    if (context <= 0) fail("A real WebGL 2 context is required; WebGL 1 is not a fallback");
    if (tcm_webgl2_make_current(context) != EMSCRIPTEN_RESULT_SUCCESS)
        fail("The render thread could not own its WebGL 2 context");
    EmscriptenWebGLContextAttributes attributes;
    if (emscripten_webgl_get_context_attributes(context, &attributes) != EMSCRIPTEN_RESULT_SUCCESS ||
        attributes.majorVersion != 2)
        fail("The transport is not WebGL 2");
    if (tcm_webgl2_host_proc(NULL) || tcm_webgl2_host_proc("") ||
        tcm_webgl2_host_proc("tcm_missing_graphics_function"))
        fail("Unknown raw GLES symbols must resolve to null");

    /* gl4es owns desktop GL state and shader conversion. Emscripten provides
       ONLY raw GLES/WebGL transport; LEGACY_GL_EMULATION is not enabled. */
    set_getprocaddress(tcm_webgl2_host_proc);
    set_getmainfbsize(dimensions);
    initialize_gl4es();
#define LOAD(ret, name, args) \
    desktop_##name = (ret (*) args)gl4es_GetProcAddress(#name); \
    if (!desktop_##name) fail("Missing desktop OpenGL procedure: " #name);
    PROCEDURES(LOAD)
#undef LOAD

    printf("TCM_WEBGL2_VERSION %s\n", desktop_glGetString(GL_VERSION));
    no_error("desktop driver initialization");
    int width = 0, height = 0;
    dimensions(&width, &height);
    if (width != 64 || height != 64) fail("Unexpected drawing-buffer dimensions");
    desktop_glViewport(0, 0, width, height);
    desktop_glClearColor(0, 0, 1, 1);
    desktop_glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
    desktop_glMatrixMode(GL_PROJECTION);
    desktop_glLoadIdentity();
    desktop_glMatrixMode(GL_MODELVIEW);
    desktop_glLoadIdentity();
    desktop_glBegin(GL_TRIANGLES);
    desktop_glColor3f(1, 0, 0);
    desktop_glVertex2f(-0.75f, -0.75f);
    desktop_glVertex2f(0.75f, -0.75f);
    desktop_glVertex2f(0, 0.75f);
    desktop_glEnd();
    desktop_glFinish();
    no_error("desktop fixed-function draw");
    expect_pixel(32, 24, 255, 0, 0, "fixed_inside");
    expect_pixel(2, 62, 0, 0, 255, "fixed_outside");

    /* GLSL 1.20 is desktop GLSL, not an ES shader pasted into WebGL. This
       exercises actual shader conversion, VBO upload, and native dispatch. */
    GLuint vertex = shader(GL_VERTEX_SHADER,
        "#version 120\nattribute vec2 position;\n"
        "void main() { gl_Position = vec4(position, 0.0, 1.0); }\n");
    GLuint fragment = shader(GL_FRAGMENT_SHADER,
        "#version 120\nvoid main() { gl_FragColor = vec4(0.0, 1.0, 0.0, 1.0); }\n");
    GLuint program = desktop_glCreateProgram();
    desktop_glAttachShader(program, vertex);
    desktop_glAttachShader(program, fragment);
    desktop_glBindAttribLocation(program, 0, "position");
    desktop_glLinkProgram(program);
    GLint linked = 0;
    desktop_glGetProgramiv(program, GL_LINK_STATUS, &linked);
    if (!linked) {
        char log[4096] = {0};
        desktop_glGetProgramInfoLog(program, sizeof(log), NULL, log);
        fprintf(stderr, "Program link: %s\n", log);
        fail("Converted desktop shaders did not link");
    }
    desktop_glUseProgram(program);
    static const GLfloat triangle[] = {-0.75f, -0.75f, 0.75f, -0.75f, 0, 0.75f};
    GLuint buffer = 0;
    desktop_glGenBuffers(1, &buffer);
    desktop_glBindBuffer(GL_ARRAY_BUFFER, buffer);
    desktop_glBufferData(GL_ARRAY_BUFFER, sizeof(triangle), triangle, GL_STATIC_DRAW);
    desktop_glEnableVertexAttribArray(0);
    desktop_glVertexAttribPointer(0, 2, GL_FLOAT, GL_FALSE, 0, NULL);
    desktop_glClear(GL_COLOR_BUFFER_BIT);
    desktop_glDrawArrays(GL_TRIANGLES, 0, 3);
    desktop_glFinish();
    no_error("converted desktop shader draw");
    expect_pixel(32, 24, 0, 255, 0, "shader_inside");
    expect_pixel(2, 62, 0, 0, 255, "shader_outside");
    desktop_glDisableVertexAttribArray(0);
    desktop_glBindBuffer(GL_ARRAY_BUFFER, 0);
    desktop_glUseProgram(0);
    desktop_glDeleteBuffers(1, &buffer);
    desktop_glDeleteProgram(program);
    desktop_glDeleteShader(vertex);
    desktop_glDeleteShader(fragment);
    no_error("desktop cleanup");
    int browser_thread = emscripten_is_main_browser_thread();
    if (!browser_thread && !worker_gpu_guard_installed()) fail("The render-worker WebGPU guard was not installed");
    if (tcm_webgl2_destroy(context) != EMSCRIPTEN_RESULT_SUCCESS) fail("Context destruction failed");
    context = 0;
    if (emscripten_webgl_get_current_context() || tcm_webgl2_host_proc("glClear"))
        fail("Context/dispatch survived destruction");
    if (forbidden_gpu_accesses()) fail("The native test accessed WebGPU");
    printf("TCM_WEBGL2_PASS {\"webglVersion\":2,\"browserThread\":%d,\"pixelChecks\":4,\"webgpuAccesses\":0}\n", browser_thread);
    return 0;
}
