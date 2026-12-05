#!/usr/bin/env python3
"""Reject incomplete compiled-runtime caches and incomplete Pages distributions."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

PAGES_LIMIT = 1024 ** 3
LICENSES = ("Krypton-MIT.txt", "glslang.txt", "SPIRV-Cross.txt", "emscripten-glfw-Apache-2.0.txt")


def verify(root: Path, runtime_only: bool = False) -> int:
    required = ["_framework/dotnet.js", "_framework/split-resources.json", "_framework/split-resources.js", "graphics/build-info.json"]
    required += [f"graphics/licenses/{name}" for name in LICENSES]
    if not runtime_only:
        required += ["index.html", "game.html", "coi-serviceworker.js"]
    for name in required:
        path = root / name
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f"Missing required site asset: {name}")

    framework = root / "_framework"
    manifest = json.loads((framework / "split-resources.json").read_text())
    for name, entry in manifest.items():
        if not name or Path(name).name != name or "/" in name or "\\" in name:
            raise ValueError(f"Invalid framework resource name: {name!r}")
        parts, size = entry.get("parts"), entry.get("size")
        if type(parts) is not int or not 0 < parts < 1000 or type(size) is not int or size <= 0:
            raise ValueError(f"Invalid split framework resource: {name}")
        chunks = [framework / f"{name}{i}" for i in range(parts)]
        if any(not chunk.is_file() or not chunk.stat().st_size for chunk in chunks):
            raise ValueError(f"Missing split framework chunk: {name}")
        if sum(chunk.stat().st_size for chunk in chunks) != size:
            raise ValueError(f"Wrong split framework size: {name}")
    if not any(framework.glob("dotnet.native*.wasm")) and not any(name.startswith("dotnet.native") and name.endswith(".wasm") for name in manifest):
        raise ValueError("Missing native WebAssembly runtime")
    if not any(framework.glob("dotnet.native*.js")):
        raise ValueError("Missing native runtime JavaScript")

    info = json.loads((root / "graphics/build-info.json").read_text())
    entries = info.get("desktopEntryPoints")
    if info.get("exceptionHandling") != "wasm-standard" or type(entries) is not int or entries <= 0:
        raise ValueError("Missing standardized-EH native graphics build identity")
    image = root / "image"
    if not image.is_dir() or not any(path.is_file() for path in image.rglob("*")):
        raise ValueError("Missing Java runtime image; refusing a launcher-only distribution")
    if not runtime_only:
        if '<div id="app"' not in (root / "index.html").read_text() or not any((root / "assets").glob("launcher-*.js")):
            raise ValueError("The artifact is not the built launcher; refusing repository/Jekyll content")
    total = sum(path.stat().st_size for path in root.rglob("*") if path.is_file())
    if total > PAGES_LIMIT:
        raise ValueError(f"Site exceeds the GitHub Pages 1 GiB limit: {total} bytes")
    return total


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--runtime-only", action="store_true")
    args = parser.parse_args()
    total = verify(args.root, args.runtime_only)
    if not args.runtime_only:
        (args.root / ".nojekyll").touch()
    print(f"{'Compiled runtime' if args.runtime_only else 'Complete site'} verified: {total / 1024 ** 2:.1f} MiB")


if __name__ == "__main__":
    main()
