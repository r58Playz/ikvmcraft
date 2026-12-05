#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build TCMCraft's native, runtime-selected WebGPU/WebGL2 graphics libraries.

Sources are pinned and checksum-verified; generated code and binaries are kept
outside Git. Uses the same Emscripten SDK as the .NET/IKVM application.
"""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tarfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
CACHE = ROOT / ".cache" / "graphics"
SOURCES = {
    "krypton": ("BZLZHH/NG-GL4ES", "6e153a1622a8d9ef903f7975aafbef2453571bab", "f6aedbdbc8b522ce0077211056092cf9509f742767fdef89c99dd7b730cccc49"),
    "glslang": ("KhronosGroup/glslang", "7099c123729e02f81d70559e79ee4360096fdfe5", "e9faa53a041a398abd3618b4c259a52e1ed16578a5d91221f201d7dc11eae0de"),
    "spirv-cross": ("KhronosGroup/SPIRV-Cross", "adec7acbf41a988713cdb85f93f26c8ca5ea863e", "1bed78fb2c43c877058c21bf1d9bfa2332df935960c6901bb141f4ef34cd9f03"),
    "glfw": ("pongasoft/emscripten-glfw", "v3.4.0.20250607", "303de01c82a6bfb0687ab53ebe3ab1fb839b6c4a0b33df4c62d7ca1989f66e98"),
}
GLFW_PATCH_REVISION = "28c12d731ea44b265a511e6be02dcae9c2687f15"
GLFW_PATCH_SHA256 = "a8b81dd757e25c5bfc3f4f16138517722048555f91e63df03b0cdaf403991ac0"
WINK_REVISION = "8c5e9322e5e85a539ecbbab8c0905a8175526372"


def run(*args, **kwargs):
    print("+", shlex.join(map(str, args)), flush=True)
    return subprocess.run(list(map(str, args)), check=True, **kwargs)


def checked_download(url, destination, digest):
    if not destination.exists():
        destination.parent.mkdir(parents=True, exist_ok=True)
        partial = destination.with_suffix(".part")
        with urlopen(url, timeout=120) as response, partial.open("wb") as output:
            shutil.copyfileobj(response, output)
        partial.replace(destination)
    if hashlib.sha256(destination.read_bytes()).hexdigest() != digest:
        raise RuntimeError(f"Checksum mismatch: {destination}; refusing to use this source")
    return destination


def checked_github_file(repository, path, revision, destination, digest):
    if not destination.exists():
        url = f"https://api.github.com/repos/{repository}/contents/{path}?ref={revision}"
        with urlopen(url, timeout=60) as response:
            data = json.load(response)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(base64.b64decode(data["content"]))
    if hashlib.sha256(destination.read_bytes()).hexdigest() != digest:
        raise RuntimeError(f"Checksum mismatch: {destination}")
    return destination


def source(name):
    repo, revision, digest = SOURCES[name]
    archive = checked_download(f"https://codeload.github.com/{repo}/tar.gz/{revision}", CACHE / "downloads" / f"{name}.tar.gz", digest)
    dest = CACHE / "sources" / name
    marker = dest / ".tcm-source-sha256"
    if marker.exists() and marker.read_text().strip() == digest:
        return dest
    if dest.exists():
        shutil.rmtree(dest)
    dest.mkdir(parents=True)
    # Strip only the single top-level directory, validating every entry first.
    with tarfile.open(archive) as tar:
        members = tar.getmembers()
        roots = {m.name.split("/")[0] for m in members}
        if len(roots) != 1:
            raise RuntimeError(f"Multiple archive roots in {archive}")
        for member in members:
            components = Path(member.name).parts[1:]
            if not components:
                continue
            member.name = str(Path(*components))
            target = (dest / member.name).resolve()
            if not target.is_relative_to(dest.resolve()):
                raise RuntimeError(f"Unsafe archive path: {member.name}")
            if member.issym() or member.islnk():
                link = target.parent / member.linkname if member.issym() else dest / member.linkname
                if not link.resolve().is_relative_to(dest.resolve()):
                    raise RuntimeError(f"Unsafe archive link: {member.name}")
            elif not (member.isfile() or member.isdir()):
                raise RuntimeError(f"Unexpected archive entry: {member.name}")
            tar.extract(member, dest)
    marker.write_text(digest + "\n")
    return dest


def replace_once(path, old, new):
    text = path.read_text()
    if text.count(old) != 1:
        raise RuntimeError(f"Source patch did not match once: {path}: {old[:80]}")
    path.write_text(text.replace(old, new))


def prepare_krypton():
    original = source("krypton")
    patch = HERE / "krypton-webgl2.patch"
    identity = hashlib.sha256(patch.read_bytes() if patch.exists() else b"").hexdigest()
    dest = CACHE / "krypton"
    marker = dest / ".tcm-port-identity"
    if not marker.exists() or marker.read_text() != identity:
        if dest.exists():
            shutil.rmtree(dest)
        shutil.copytree(original, dest)
        if patch.exists():
            run("git", "apply", patch, cwd=dest, env={**os.environ, "GIT_CEILING_DIRECTORIES": str(CACHE)})
        marker.write_text(identity)
    for name, directory in (("glslang", "glslang"), ("spirv-cross", "SPIRV-Cross")):
        dep = source(name)
        target = dest / "3rdparty" / directory
        if target.is_symlink():
            target.unlink()
        elif target.exists():
            shutil.rmtree(target)
        target.symlink_to(dep, target_is_directory=True)
    return dest


def prepare_glfw():
    original = source("glfw")
    upstream = checked_github_file("r58Playz/IKVM-WASM-Build", "tools/native-deps/emscripten-glfw.patch",
                                   GLFW_PATCH_REVISION, CACHE / "downloads" / "emscripten-glfw.patch", GLFW_PATCH_SHA256)
    identity = hashlib.sha256(upstream.read_bytes() + (HERE / "backend.h").read_bytes() + Path(__file__).read_bytes()).hexdigest()
    dest = CACHE / "glfw"
    marker = dest / ".tcm-port-identity"
    if not marker.exists() or marker.read_text() != identity:
        if dest.exists():
            shutil.rmtree(dest)
        shutil.copytree(original, dest)
        run("git", "apply", upstream, cwd=dest, env={**os.environ, "GIT_CEILING_DIRECTORIES": str(CACHE)})
        cpp = dest / "src" / "cpp" / "glfw3.cpp"
        text = cpp.read_text()
        start = text.index("// The GL seam on mesa-wink")
        end = text.index("//------------------------------------------------------------------------\n// glfwInit", start)
        # Preserve the existing event, input, OPFS and thread fixes. Only move
        # backend definitions out of GLFW into our runtime-selected native seam.
        cpp.write_text(text[:start] + text[end:])
        shutil.copyfile(HERE / "backend.h", dest / "src" / "cpp" / "emscripten" / "glfw3" / "gl_backend.h")
        # Desktop profile hints must survive GLFW: modern Minecraft requests
        # core GL, while legacy clients need the compatibility profile. Treating
        # every context as compatibility incorrectly makes LWJGL demand removed
        # fixed-function APIs when constructing modern core capabilities.
        replace_once(dest / "src/cpp/emscripten/glfw3/Config.h",
                     "  // Window\n", "  int fOpenGLProfile{GLFW_OPENGL_ANY_PROFILE};\n  int fOpenGLForwardCompat{GLFW_FALSE};\n\n  // Window\n")
        replace_once(dest / "src/cpp/emscripten/glfw3/Context.cpp",
                     "    case GLFW_CONTEXT_VERSION_MINOR:\n      fConfig.fContextVersionMinor = iValue;\n      break;",
                     """    case GLFW_CONTEXT_VERSION_MINOR:
      fConfig.fContextVersionMinor = iValue;
      break;

    case GLFW_OPENGL_PROFILE:
      if(iValue == GLFW_OPENGL_ANY_PROFILE || iValue == GLFW_OPENGL_CORE_PROFILE || iValue == GLFW_OPENGL_COMPAT_PROFILE)
        fConfig.fOpenGLProfile = iValue;
      else
        kErrorHandler.logError(GLFW_INVALID_ENUM, "Invalid OpenGL context profile");
      break;

    case GLFW_OPENGL_FORWARD_COMPAT:
      fConfig.fOpenGLForwardCompat = toGlfwBool(iValue);
      break;""")
        window = dest / "src/cpp/emscripten/glfw3/Window.cpp"
        replace_once(window, "    fWebGLContextHandle = gl_backend_webgl_create_context",
                     "    gl_backend_set_context_profile(fConfig.fOpenGLProfile == GLFW_OPENGL_CORE_PROFILE, fConfig.fOpenGLForwardCompat);\n    fWebGLContextHandle = gl_backend_webgl_create_context")
        replace_once(window, "int Window::getAttrib(int iAttrib)\n{\n  switch(iAttrib)\n  {", """int Window::getAttrib(int iAttrib)
{
  switch(iAttrib)
  {
    case GLFW_OPENGL_PROFILE:
      return fConfig.fOpenGLProfile == GLFW_OPENGL_CORE_PROFILE ? GLFW_OPENGL_CORE_PROFILE : GLFW_OPENGL_COMPAT_PROFILE;
    case GLFW_OPENGL_FORWARD_COMPAT:
      return fConfig.fOpenGLForwardCompat;""")
        js = dest / "src" / "js" / "lib_emscripten_glfw3.js"
        # CSS layout can be fractional; GLFW's native position fields are ints.
        # Explicit conversion also keeps ASSERTIONS=2 integration builds valid.
        replace_once(js, "'rect.x', 'i32'", "'Math.round(rect.x)', 'i32'")
        replace_once(js, "'rect.y', 'i32'", "'Math.round(rect.y)', 'i32'")
        marker.write_text(identity)
    return dest


def wink_headers():
    dest = CACHE / "wink-include"
    for name, digest in (("wink.h", "56bb2a3cadd888d4262be62fb69521e12c28aa46e0975a7fcd83f037c359ea20"),
                         ("wink_emscripten_compat.h", "480cfdcb6614ccbcaa3894a68c96c260143028c0cc7da2a8c1e9ae3a5a4c20da")):
        checked_github_file("MercuryWorkshop/mesa-wink", f"src/gallium/targets/wink-wasm/{name}", WINK_REVISION, dest / name, digest)
    return dest


def namespaces(source_dir, build):
    texts = [p.read_text(errors="replace") for folder in ("src/gl", "src/glx", "include/GL", "include/GLES", "include/GLES3")
             for p in (source_dir / folder).rglob("*") if p.suffix in (".h", ".c", ".cpp", ".inc")]
    all_text = "\n".join(texts)
    gl_names = set(re.findall(r"\bgl[A-Z][A-Za-z0-9]*\b", all_text))
    wrappers = set(re.findall(r"\bgl4es_(gl[A-Z][A-Za-z0-9]*)\b", all_text))
    raw = set()
    for path in (source_dir / "src" / "gl").rglob("*"):
        if path.suffix not in (".c", ".cpp"):
            continue
        text = re.sub(r"/\*.*?\*/|//[^\n]*", "", path.read_text(), flags=re.S)
        raw.update(re.findall(r"\b(gl[A-Z][A-Za-z0-9]*)\s*\([^;{}]*\)\s*\{", text))
        raw.update(re.findall(r"NATIVE_FUNCTION_HEAD\([^,]+,\s*(gl\w+)", text))
    # Symbol-label pragmas, NOT #define glFoo: GLES's LOAD_GLES macros stringify
    # their arguments. Macro renaming would change the browser lookup names or
    # recurse into this desktop wrapper in a single static Wasm namespace.
    lines = ["/* Generated symbol labels; only included by the compatibility driver. */"]
    # Krypton's evaluator comes from old Mesa. Wink contains the same public
    # helper names in its monolithic Mesa object, so GL entry-point namespacing
    # alone is insufficient when both real backends are linked.
    for name in sorted(set(re.findall(r"\b_math_[A-Za-z0-9_]+\b", all_text))):
        lines.append(f"#pragma redefine_extname {name} tcm_krypton{name}")
    for name in sorted(gl_names):
        target = f"tcm_krypton_{name}"
        if name not in raw:
            if name in wrappers:
                target = f"gl4es_{name}"
            elif name.endswith(("ARB", "EXT", "OES")) and name[:-3] in wrappers:
                target = f"gl4es_{name[:-3]}"
        lines.append(f"#pragma redefine_extname {name} {target}")
    path = build / "namespaces.h"
    content = "\n".join(lines) + "\n"
    if not path.exists() or path.read_text() != content:
        path.write_text(content)


def write_proc_table(nm, archive, output):
    symbols = subprocess.check_output([nm, "--defined-only", "--extern-only", str(archive)], text=True)
    entries = {}
    for symbol in re.findall(r"\b[TW]\s+(\S+)", symbols):
        if symbol.startswith("gl4es_gl"):
            entries[symbol[6:]] = symbol
    # These are real desktop wrappers, not the browser's similarly named GLES
    # imports. Keep their symbol namespace private to the compatibility driver.
    for symbol in re.findall(r"\b[TW]\s+(tcm_krypton_gl\w+)", symbols):
        entries[symbol[len("tcm_krypton_"):]] = symbol
    lines = ["/* Generated from the archive's actual exported functions. */", "#include <string.h>", "#include <stddef.h>"]
    for index, (name, symbol) in enumerate(sorted(entries.items())):
        lines.append(f'extern void tcm_proc_{index}(void) __asm__("{symbol}");')
    lines.append("void *tcm_glcompat_proc(const char *name) {")
    for index, (name, _) in enumerate(sorted(entries.items())):
        lines.append(f'    if (!strcmp(name, "{name}")) return (void *)tcm_proc_{index};')
    lines.append("    return NULL;\n}")
    output.write_text("\n".join(lines) + "\n")
    return len(entries)


def check_wink_collisions(nm, libraries, wink_libraries):
    def strong_symbols(paths):
        text = subprocess.check_output([nm, "--defined-only", "--extern-only", *map(str, paths)], text=True)
        return set(re.findall(r"\b[BDGIRST]\s+(\S+)", text))
    collisions = strong_symbols(libraries) & strong_symbols(wink_libraries)
    if collisions:
        raise RuntimeError("Native backend symbol collisions with real wink: " + ", ".join(sorted(collisions)))
    print("Real wink/native desktop-driver strong-symbol collision check passed", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, default=min(os.cpu_count() or 2, 4))
    parser.add_argument("--output", type=Path, default=ROOT / "statics" / "graphics")
    parser.add_argument("--tests", action="store_true", help="Also link GLFW/WebGL2 tests with real wink when installed (otherwise explicit aborting test stubs); not the game")
    parser.add_argument("--compat-only", action="store_true", help="Build desktop-GL compatibility archive without GLFW")
    args = parser.parse_args()
    if args.tests and args.compat_only:
        parser.error("--tests requires the GLFW/backend build")
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    emcc = shutil.which(os.environ.get("EMCC", "emcc"))
    cmake = shutil.which(os.environ.get("CMAKE", "cmake"))
    if not emcc or not cmake:
        parser.error("Use the application's Emscripten SDK and install CMake/Ninja")
    emcc = Path(emcc).resolve()
    emcmake = emcc.parent / "emcmake"
    emar = emcc.parent / "emar"
    # llvm-nm is beside clang in the frozen SDK, or discoverable on PATH.
    nm = shutil.which("llvm-nm")
    if not nm:
        config_output = subprocess.check_output([emcc.parent / "em-config", "LLVM_ROOT"], text=True).strip()
        nm = str(Path(config_output) / "llvm-nm")
    build = CACHE / "build"
    build.mkdir(parents=True, exist_ok=True)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    krypton = prepare_krypton()
    namespaces(krypton, build)
    run(emcmake, cmake, "-S", HERE, "-B", build, "-G", "Ninja" if shutil.which("ninja") else "Unix Makefiles",
        "-DCMAKE_BUILD_TYPE=Release", f"-DTCM_KRYPTON_SOURCE={krypton}")
    run(cmake, "--build", build, "--target", "tcm_glcompat", "--parallel", args.jobs)
    archive = build / "libtcm_glcompat.a"
    count = write_proc_table(nm, archive, build / "proc_table.c")
    run(emcc, "-O2", "-pthread", "-fwasm-exceptions", "-sWASM_LEGACY_EXCEPTIONS=0", "-c", build / "proc_table.c", "-o", build / "proc_table.o")
    run(emar, "rcs", archive, build / "proc_table.o")
    libraries = [archive, build / "glslang" / "glslang" / "libglslang.a",
                 build / "spirv-cross" / "libspirv-cross-c.a", build / "spirv-cross" / "libspirv-cross-glsl.a",
                 build / "spirv-cross" / "libspirv-cross-core.a"]
    for library in libraries:
        if not library.is_file():
            raise RuntimeError(f"Missing native graphics library: {library}")
        shutil.copyfile(library, output / library.name)
    print(f"Staged {count} desktop-GL entry points in {output}", flush=True)
    (output / "build-info.json").write_text(json.dumps({
        "sources": {name: {"repository": value[0], "revision": value[1], "sha256": value[2]} for name, value in SOURCES.items()},
        "emscripten": subprocess.check_output([emcc, "--version"], text=True).splitlines()[0],
        "desktopEntryPoints": count,
        "exceptionHandling": "wasm-standard",
    }, indent=2) + "\n")
    if not args.compat_only:
        glfw = prepare_glfw()
        glfw_build = CACHE / "glfw-build"
        run(emcmake, cmake, "-S", glfw, "-B", glfw_build, "-G", "Ninja" if shutil.which("ninja") else "Unix Makefiles",
            "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_CXX_FLAGS=-fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=0")
        run(cmake, "--build", glfw_build, "--target", "glfw3_pthread", "--parallel", args.jobs)
        shutil.copyfile(glfw_build / "libglfw3_pthread.a", output / "libglfw3.a")
        shutil.copyfile(glfw / "src" / "js" / "lib_emscripten_glfw3.js", output / "lib_emscripten_glfw3.js")
        headers = wink_headers()
        objects = []
        for name in ("backend", "compat"):
            obj = build / f"{name}.o"
            run(emcc, "-O3", "-pthread", "-fwasm-exceptions", "-sWASM_LEGACY_EXCEPTIONS=0", "-I", headers, "-c", HERE / f"{name}.c", "-o", obj)
            objects.append(obj)
        run(emar, "rcs", output / "libtcm_backend.a", *objects)
    licenses = output / "licenses"
    licenses.mkdir(exist_ok=True)
    shutil.copyfile(source("krypton") / "LICENSE", licenses / "Krypton-MIT.txt")
    shutil.copyfile(source("glslang") / "LICENSE.txt", licenses / "glslang.txt")
    shutil.copyfile(source("spirv-cross") / "LICENSE", licenses / "SPIRV-Cross.txt")
    shutil.copytree(source("spirv-cross") / "LICENSES", licenses / "SPIRV-Cross", dirs_exist_ok=True)
    if not args.compat_only:
        shutil.copyfile(source("glfw") / "LICENSE.txt", licenses / "emscripten-glfw-Apache-2.0.txt")

    wink_libraries = [ROOT / "statics" / name for name in ("libwink.a", "libwink_webgpu.a", "libwink_tint.a")]
    real_wink = all(path.is_file() for path in wink_libraries)
    if real_wink and not args.compat_only:
        check_wink_collisions(nm, [output / "libglfw3.a", output / "libtcm_backend.a", *libraries], wink_libraries)

    if args.tests:
        wwwroot = CACHE / "wwwroot"
        wwwroot.mkdir(exist_ok=True)
        tests = HERE / "tests"
        # Full-runtime builds test the real dual-library link before paying
        # for managed AOT. A standalone developer build without statics uses
        # explicitly aborting wink stubs instead; it cannot validate real wink.
        wink_sources = wink_libraries if real_wink else [tests / "abort-wink.c"]
        wink_js = sorted((ROOT / "statics" / "wink-js").glob("*.js")) if real_wink else []
        if real_wink and len(wink_js) != 5:
            raise RuntimeError("Expected the five pinned wink JavaScript libraries")
        print("GLFW integration link: " + ("REAL wink + WebGL2" if real_wink else "aborting wink test boundary + WebGL2"), flush=True)
        common = [emcc, "-O2", "-pthread", "-fwasm-exceptions", "-sWASM_LEGACY_EXCEPTIONS=0", "-I", HERE,
                  "-I", glfw / "include", "-I", krypton / "include", "-I", headers,
                  tests / "glfw.c", *wink_sources,
                  output / "libglfw3.a", output / "libtcm_backend.a",
                  *[output / library.name for library in libraries],
                  "--js-library", output / "lib_emscripten_glfw3.js",
                  "--pre-js", ROOT / "native" / "webgl2" / "forbid-worker-webgpu.js",
                  "-sDEFAULT_TO_CXX=1", "-sSUPPORT_LONGJMP=wasm", "-sWASMFS=1", "-sMALLOC=dlmalloc",
                  "-sMIN_WEBGL_VERSION=2", "-sMAX_WEBGL_VERSION=2", "-sGL_ENABLE_GET_PROC_ADDRESS=1",
                  "-sFULL_ES2=1", "-sFULL_ES3=1", "-sOFFSCREENCANVAS_SUPPORT=1", "-sOFFSCREEN_FRAMEBUFFER=1",
                  "-sPTHREAD_POOL_SIZE=1", "-sALLOW_MEMORY_GROWTH=1", "-sINITIAL_MEMORY=67108864",
                  "-sMAXIMUM_MEMORY=536870912", "-sASSERTIONS=2", "-sGL_ASSERTIONS=1",
                  "-sENVIRONMENT=web,worker", "-sEXIT_RUNTIME=1"]
        for js in wink_js:
            common.extend(["--js-library", js])
        run(*common, "-o", wwwroot / "main.js")
        run(*common, "-sPROXY_TO_PTHREAD=1", '-sOFFSCREENCANVASES_TO_PTHREAD=""', "-o", wwwroot / "worker.js")
        shutil.copyfile(tests / "index.html", wwwroot / "index.html")
        shutil.copyfile(output / "build-info.json", wwwroot / "build-info.json")
        (wwwroot / "test-info.json").write_text(json.dumps({"wink": "real" if real_wink else "aborting-test-stubs", "minecraft": False, "exceptionHandling": "wasm-standard"}) + "\n")
        print("GLFW integration tests ready: pnpm --dir frontend test:native-graphics", flush=True)


if __name__ == "__main__":
    main()
