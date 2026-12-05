/* SPDX-License-Identifier: AGPL-3.0-or-later */
#include <GLES3/gl3.h>
#include <emscripten/html5_webgl.h>
#include <stddef.h>
#include <string.h>

void *tcm_glcompat_proc(const char *name);
const GLubyte *gl4es_glGetString(GLenum name);
void gl4es_glGetIntegerv(GLenum name, GLint *value);
void gl4es_glFlush(void);
void gl4es_glFramebufferTexture2D(GLenum, GLenum, GLenum, GLuint, GLint);

/* Do not inherit the mobile driver's optimistic 4.6/extension advertisements.
   In particular, buffer_storage, DSA, compute, SSBOs and indirect/multidraw
   extensions must not switch Minecraft/mods onto unsupported WebGL paths. */
static const char *extensions[] = {
    "GL_ARB_vertex_buffer_object", "GL_ARB_vertex_array_object",
    "GL_ARB_multitexture", "GL_ARB_texture_env_combine", "GL_ARB_texture_env_dot3",
    "GL_ARB_texture_env_crossbar", "GL_ARB_texture_non_power_of_two",
    "GL_ARB_shader_objects", "GL_ARB_vertex_shader", "GL_ARB_fragment_shader",
    "GL_ARB_shading_language_100", "GL_ARB_framebuffer_object", "GL_EXT_framebuffer_object",
    "GL_EXT_framebuffer_blit", "GL_EXT_framebuffer_multisample",
    "GL_ARB_map_buffer_range", "GL_ARB_copy_buffer", "GL_ARB_uniform_buffer_object",
    "GL_ARB_sampler_objects", "GL_ARB_draw_instanced", "GL_ARB_instanced_arrays",
    "GL_EXT_texture_filter_anisotropic", "GL_EXT_texture_edge_clamp",
    "GL_EXT_bgra", "GL_EXT_packed_pixels", "GL_EXT_secondary_color",
    "GL_EXT_compiled_vertex_array", "GL_EXT_draw_range_elements",
};
#define EXTENSION_COUNT ((GLint)(sizeof(extensions) / sizeof(extensions[0])))
static char extension_string[2048];
static int core_profile;
static int forward_compatible;

void tcm_glcompat_set_profile(int core, int forward) {
    core_profile = !!core;
    forward_compatible = !!forward;
}

static const GLubyte *desktop_string(GLenum name) {
    if (name == GL_VERSION) return (const GLubyte *)"3.3 TCMCraft WebGL2 (experimental compatibility)";
    if (name == GL_SHADING_LANGUAGE_VERSION) return (const GLubyte *)"3.30 TCMCraft (GLSL ES 3.00 translation)";
    if (name == GL_EXTENSIONS) {
        if (!*extension_string) {
            for (int i = 0; i < EXTENSION_COUNT; ++i) {
                if (i) strcat(extension_string, " ");
                strcat(extension_string, extensions[i]);
            }
        }
        return (const GLubyte *)extension_string;
    }
    return gl4es_glGetString(name);
}

static const GLubyte *desktop_string_indexed(GLenum name, GLuint index) {
    return name == GL_EXTENSIONS && index < EXTENSION_COUNT ? (const GLubyte *)extensions[index] : NULL;
}

static void desktop_integer(GLenum name, GLint *value) {
    if (!value) return;
    if (name == GL_NUM_EXTENSIONS) *value = EXTENSION_COUNT;
    else if (name == 0x9126 /* GL_CONTEXT_PROFILE_MASK */) *value = core_profile ? 1 : 2;
    else if (name == 0x821E /* GL_CONTEXT_FLAGS */) *value = forward_compatible ? 1 : 0;
    else if (name == GL_MAJOR_VERSION) *value = 3;
    else if (name == GL_MINOR_VERSION) *value = 3;
    else gl4es_glGetIntegerv(name, value);
}

static void desktop_framebuffer_texture(GLenum target, GLenum attachment, GLuint texture, GLint level) {
    gl4es_glFramebufferTexture2D(target, attachment, GL_TEXTURE_2D, texture, level);
}

void tcm_glcompat_flush(void) { gl4es_glFlush(); }

/* The GLX swap hook is used only by the wrapper's optional blit-to-screen path;
   GLFW handles actual presentation. Avoid an unresolved desktop GLX dependency. */
void gl4es_SwapBuffers_currentContext(void) { gl4es_glFlush(); }

void *tcm_glcompat_get_proc(const char *name) {
    if (!name || !*name) return NULL;
    if (!strcmp(name, "glGetString")) return (void *)desktop_string;
    if (!strcmp(name, "glGetStringi")) return (void *)desktop_string_indexed;
    if (!strcmp(name, "glGetIntegerv")) return (void *)desktop_integer;
    if (!strcmp(name, "glFramebufferTexture")) return (void *)desktop_framebuffer_texture;
    void *result = tcm_glcompat_proc(name);
    if (result) return result;
    /* Native WebGL2 functions not requiring desktop emulation (sync objects,
       unsigned uniforms, UBO queries, etc.) keep the real Emscripten ABI. */
    result = emscripten_webgl_get_proc_address(name);
    if (result) return result;
    size_t length = strlen(name);
    if (length > 3 && length < 128 && (!strcmp(name + length - 3, "ARB") ||
        !strcmp(name + length - 3, "EXT") || !strcmp(name + length - 3, "OES"))) {
        char core[128];
        memcpy(core, name, length - 3);
        core[length - 3] = 0;
        result = tcm_glcompat_proc(core);
        if (!result) result = emscripten_webgl_get_proc_address(core);
    }
    return result;
}

/* Some driver internals query their own exported functions by name. */
void *gl4es_GetProcAddress(const char *name) { return tcm_glcompat_get_proc(name); }
