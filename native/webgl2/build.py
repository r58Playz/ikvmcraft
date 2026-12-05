#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the isolated native desktop-GL -> WebGL2 proof, not the IKVM runtime.

Requires Emscripten (emcc/emcmake), CMake, and Make or Ninja. Sources and generated
binaries stay in .cache. No historical Krypton/MobileGlues patches are applied.
"""

import argparse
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
GL4ES_REVISION = "8b1a3da5d2331d0f88b70be25963182d46eed857"
GL4ES_SHA256 = "1c13cd4064497e12b566fcdb235cf96baacd0e2c2b8f55947e857b17f3b84ac4"
GL4ES_URL = f"https://codeload.github.com/ptitSeb/gl4es/tar.gz/{GL4ES_REVISION}"


def run(*args, **kwargs):
    print("+", shlex.join(map(str, args)), flush=True)
    subprocess.run(list(map(str, args)), check=True, **kwargs)


def checked_source(cache):
    archive = cache / f"gl4es-{GL4ES_REVISION}.tar.gz"
    if not archive.exists():
        partial = archive.with_suffix(".part")
        with urlopen(GL4ES_URL, timeout=60) as response, partial.open("wb") as output:
            shutil.copyfileobj(response, output)
        partial.replace(archive)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != GL4ES_SHA256:
        raise RuntimeError(f"Source checksum mismatch: {archive}. Refusing to extract or compile it.")
    source = cache / f"gl4es-{GL4ES_REVISION}"
    marker = source / ".tcm-source-sha256"
    if marker.exists():
        if marker.read_text().strip() != GL4ES_SHA256:
            raise RuntimeError(f"Unexpected source cache: {source}")
        return source
    # Extraction is restricted to a pinned archive in an ignored cache. Reject
    # paths/links outside that archive's single expected source directory.
    with tarfile.open(archive) as tar:
        for member in tar.getmembers():
            destination = (cache / member.name).resolve()
            if not destination.is_relative_to(source.resolve()):
                raise RuntimeError(f"Unsafe archive path: {member.name}")
            if member.issym() or member.islnk():
                target = (destination.parent / member.linkname) if member.issym() else (cache / member.linkname)
                if not target.resolve().is_relative_to(source.resolve()):
                    raise RuntimeError(f"Unsafe archive link: {member.name}")
            elif not (member.isfile() or member.isdir()):
                raise RuntimeError(f"Unexpected archive entry: {member.name}")
        tar.extractall(cache)
    marker.write_text(GL4ES_SHA256 + "\n")
    return source


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--jobs", type=int, default=min(os.cpu_count() or 2, 4))
    args = parser.parse_args()
    if args.jobs < 1:
        parser.error("--jobs must be positive")
    emcc = shutil.which(os.environ.get("EMCC", "emcc"))
    cmake = shutil.which(os.environ.get("CMAKE", "cmake"))
    if not emcc or not cmake:
        parser.error("Install Emscripten and CMake first (see docs/webgl2-native.md).")
    emcmake = Path(emcc).parent / "emcmake"
    if not emcmake.is_file():
        parser.error(f"emcmake not found beside {emcc}")
    version = subprocess.check_output([emcc, "--version"], text=True).splitlines()[0]
    if not re.search(r"\b6\.0\.\d+", version):
        parser.error(f"This proof is tested with Emscripten 6.0.x, not {version}")
    cache = ROOT / ".cache" / "native-webgl2"
    cache.mkdir(parents=True, exist_ok=True)
    source = checked_source(cache)
    build = cache / "gl4es-build-mt"
    output = cache / "wwwroot"
    output.mkdir(parents=True, exist_ok=True)
    generator = "Ninja" if shutil.which("ninja") else "Unix Makefiles"
    run(emcmake, cmake, "-S", source, "-B", build, "-G", generator,
        "-DCMAKE_BUILD_TYPE=Release", "-DCMAKE_C_FLAGS=-pthread",
        "-DNOX11=ON", "-DNOEGL=ON", "-DSTATICLIB=ON", "-DNO_LOADER=ON", "-DNO_INIT_CONSTRUCTOR=ON")
    run(cmake, "--build", build, "--parallel", args.jobs)
    archive = source / "lib" / "libGL.a"
    common = [emcc, "-O2", "-pthread", "-I", source / "include",
              HERE / "host.c", HERE / "smoke.c", archive,
              "--pre-js", HERE / "forbid-worker-webgpu.js",
              "-sMIN_WEBGL_VERSION=2", "-sMAX_WEBGL_VERSION=2", "-sGL_ENABLE_GET_PROC_ADDRESS=1",
              "-sFULL_ES2=1", "-sFULL_ES3=1", "-sOFFSCREENCANVAS_SUPPORT=1",
              "-sPTHREAD_POOL_SIZE=1", "-sALLOW_MEMORY_GROWTH=1", "-sINITIAL_MEMORY=33554432",
              "-sMAXIMUM_MEMORY=536870912", "-sASSERTIONS=2", "-sGL_ASSERTIONS=1",
              "-sENVIRONMENT=web,worker", "-sEXIT_RUNTIME=1"]
    run(*common, "-o", output / "main.js")
    run(*common, "-sPROXY_TO_PTHREAD=1", "-sOFFSCREENCANVASES_TO_PTHREAD=#canvas", "-o", output / "worker.js")
    for name in ("main.js", "worker.js"):
        generated = (output / name).read_text()
        for forbidden in ("requestAdapter", "requestDevice", "navigator.gpu", "wink_"):
            if forbidden in generated:
                raise RuntimeError(f"Unexpected WebGPU/wink reference {forbidden!r} in {name}")
    shutil.copyfile(HERE / "smoke.html", output / "index.html")
    licenses = output / "licenses"
    licenses.mkdir(exist_ok=True)
    shutil.copyfile(source / "LICENSE", licenses / "gl4es-MIT.txt")
    (output / "build-info.json").write_text(json.dumps({
        "purpose": "Native smoke test only; not a Minecraft backend",
        "emscripten": version,
        "gl4esRevision": GL4ES_REVISION,
        "gl4esSourceSha256": GL4ES_SHA256,
        "webglVersion": 2,
        "desktopShaderTest": "GLSL 1.20",
        "webgpuLinked": False,
        "minecraftValidated": False,
    }, indent=2) + "\n")
    print(f"Built {output}. Run: cd frontend && pnpm test:native-webgl2", flush=True)


if __name__ == "__main__":
    main()
