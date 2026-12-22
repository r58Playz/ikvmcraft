#!/usr/bin/env python3
"""Prepare framework resources for Cloudflare Pages' per-file size limit.

With --strip-names the main module goes without its function names, a quarter of it, and they become a file of their own that
the page fetches when the game has crashed (frontend/src/dotnet/names.ts).
"""

import gzip
import json
import re
from pathlib import Path
import shutil
import sys


CHUNK_SIZE = 20 * 1024 * 1024
PAGES_LIMIT = 25 * 1024 * 1024
WORKER_LOADER = (
    'import { installWorkerResourceLoader, reportWorkerErrors } from "./split-resources.js";\n'
    'installWorkerResourceLoader();\n'
    'reportWorkerErrors(%s);\n'
)


# mono finds these three in a stack trace by name (exceptions-wasm-stackwalk.inc)
KEPT_NAMES = {b"mono_interp_exec_method", b"mini_llvmonly_resume_exception_il_state", b"interp_run_clause_with_il_state"}


def leb(data, at):
    value = shift = 0
    while True:
        byte = data[at]
        at += 1
        value |= (byte & 127) << shift
        shift += 7
        if byte < 128:
            return value, at


def to_leb(value):
    out = bytearray()
    while value > 127:
        out.append(value & 127 | 128)
        value >>= 7
    out.append(value)
    return bytes(out)


def sized(data):
    return to_leb(len(data)) + data


def kept_names(functions):
    """The function names subsection with KEPT_NAMES alone."""
    count, at = leb(functions, 0)
    kept = {}
    for _ in range(count):
        index, at = leb(functions, at)
        size, at = leb(functions, at)
        name = functions[at : at + size]
        at += size
        if name in KEPT_NAMES:
            kept[name] = to_leb(index) + sized(name)
    if kept.keys() != KEPT_NAMES:
        raise SystemExit(f"The main module has no function named {KEPT_NAMES - kept.keys()}")
    return to_leb(len(kept)) + b"".join(kept[name] for name in sorted(kept, key=lambda x: leb(kept[x], 0)[0]))


def strip_names(module):
    """Move the function names of a module to MODULE.names: the subsection of its name section, gzipped."""
    data = module.read_bytes()
    out = bytearray(data[:8])
    at = 8
    names = None
    while at < len(data):
        start, kind = at, data[at]
        size, body = leb(data, at + 1)
        at = body + size
        if kind == 0:
            length, content = leb(data, body)
            if data[content : content + length] == b"name":
                section = sized(b"name")
                content += length
                while content < at:
                    part = data[content]
                    size, content = leb(data, content + 1)
                    if part == 0:  # the module's own, which V8 puts into the frames' URL
                        section += bytes([part]) + sized(data[content : content + size])
                    elif part == 1:
                        names = data[content : content + size]
                        section += bytes([part]) + sized(kept_names(names))
                    content += size
                out += bytes([0]) + sized(section)
                continue
        out += data[start:at]
    if names is None:
        raise SystemExit(f"{module.name} has no function names")
    module.write_bytes(out)
    packed = gzip.compress(names, 9, mtime=0)
    module.with_suffix(".names").write_bytes(packed)
    print(f"Stripped {module.name}: {len(data)} -> {len(out)} bytes, {len(packed)} of names apart")


def split_resources(public, strip):
    framework = public / "_framework"
    manifest_path = framework / "split-resources.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else {}
    if strip:
        for module in framework.glob("dotnet.native.*.wasm"):
            strip_names(module)
    for resource in sorted(framework.iterdir()):
        if resource.suffix not in (".dll", ".wasm") or resource.stat().st_size <= CHUNK_SIZE:
            continue
        size = resource.stat().st_size
        parts = 0
        with resource.open("rb") as source:
            while chunk := source.read(CHUNK_SIZE):
                resource.with_name(resource.name + str(parts)).write_bytes(chunk)
                parts += 1
        manifest[resource.name] = {"size": size, "parts": parts}
        resource.unlink()
        print(f"Split {resource.name}: {parts} parts ({size} bytes)")

    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    shutil.copyfile(
        Path(__file__).parent / "frontend/src/dotnet/resources.js",
        framework / "split-resources.js",
    )
    for native in framework.glob("dotnet.native.*.js"):
        contents = native.read_text()
        if contents.startswith(WORKER_LOADER.partition("\n")[0]):
            continue
        command = re.search(r"cmd:\s*(\d+),\s*handler,\s*args", contents)
        if not command:
            raise SystemExit(f"{native.name} has no command that calls a handler of the page's")
        native.write_text(WORKER_LOADER % command[1] + contents)

    oversized = [
        str(path.relative_to(public))
        for path in public.rglob("*")
        if path.is_file() and path.stat().st_size > PAGES_LIMIT
    ]
    if oversized:
        raise SystemExit("Assets exceed Cloudflare Pages' 25 MiB limit:\n" + "\n".join(oversized))


if __name__ == "__main__":
    paths = [x for x in sys.argv[1:] if x != "--strip-names"]
    split_resources(Path(paths[0]) if paths else Path("frontend/public"), "--strip-names" in sys.argv)
