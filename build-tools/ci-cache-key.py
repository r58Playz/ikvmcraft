#!/usr/bin/env python3
"""Content keys for reusable build outputs, never for skipping runtime tests.

Only tracked inputs count. Cached/generated obj, bin, framework and manifest
files must not change a key after restoration. UI-only edits reuse the native
runtime, while every loader/native/dependency build input invalidates it.
"""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = b"tcm-runtime-cache-v1\0Release\0"


def native_input(name: str) -> bool:
    return name == "Makefile" or name.startswith("native/graphics/") or name == "native/webgl2/forbid-worker-webgpu.js"


def bundle_input(name: str) -> bool:
    return (name in {"build-ikvmc.py", "ikvmc.sh", "build-lwjgl-compat.py", "aotprofile.sh"}
            or name.startswith("aotprofile/")
            or (name.startswith("build-tools/") and name.endswith(".java"))
            or ("/" not in name and name.startswith("ikvmc") and name.endswith(".json")))


def runtime_input(name: str) -> bool:
    return (native_input(name) or bundle_input(name) or name.startswith("loader/")
            or name in {"split-resources.py", "frontend/src/dotnet/resources.js", "global.json", "NuGet.Config"}
            or name.startswith("Directory.Build."))


def cache_keys(root: Path, sdk: str, platform: str, aot: str = "true", opt: str = "false") -> dict[str, str]:
    if aot not in ("true", "false") or opt not in ("true", "false"):
        raise ValueError("AOT/optimization cache identities must be true or false")
    for value in (sdk, platform):
        if not re.fullmatch(r"[A-Za-z0-9._-]+", value):
            raise ValueError("SDK/platform cache identities must be plain version/platform names")
    paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode().split("\0")
    # A schema/key implementation change invalidates all output classes.
    implementation = (root / "build-tools/ci-cache-key.py").read_bytes()

    def digest(predicate) -> str:
        result = hashlib.sha256(SCHEMA + implementation)
        for name in sorted(filter(predicate, filter(None, paths))):
            result.update(name.encode() + b"\0" + (root / name).read_bytes() + b"\0")
        return result.hexdigest()

    makefile = (root / "Makefile").read_text()
    releases = []
    for variable in ("STATICS_RELEASE", "IKVM_RELEASE"):
        matches = re.findall(rf"^{variable}=([A-Za-z0-9._-]+)$", makefile, re.M)
        if len(matches) != 1:
            raise ValueError(f"Expected one literal pinned {variable} in Makefile")
        releases.append(matches[0])
    # A Makefile recipe/job-count edit may reuse the same downloaded releases,
    # but never a statics directory from different release pins.
    pins = hashlib.sha256("\0".join(releases).encode()).hexdigest()[:16]
    dependencies = digest(lambda name: native_input(name) or bundle_input(name))
    return {
        "native": f"native-browser-v1-{platform}-{digest(native_input)}",
        "runtime": f"runtime-site-v1-{platform}-{sdk}-aot{aot}-opt{opt}-{digest(runtime_input)}",
        "dependencies": f"runtime-deps-v3-{platform}-{sdk}-{pins}-{dependencies}",
        # A partial hit is only a source/download cache. CI removes derived
        # native/bundle outputs before rebuilding; it is NOT a build hit.
        "dependencies-prefix": f"runtime-deps-v3-{platform}-{sdk}-{pins}-",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", required=True)
    parser.add_argument("--platform", required=True)
    parser.add_argument("--aot", choices=("true", "false"), default="true")
    parser.add_argument("--opt", choices=("true", "false"), default="false")
    parser.add_argument("--github-output", type=Path)
    args = parser.parse_args()
    values = cache_keys(ROOT, args.sdk, args.platform, args.aot, args.opt)
    text = "".join(f"{key}={value}\n" for key, value in values.items())
    print(text, end="")
    if args.github_output:
        with args.github_output.open("a") as output:
            output.write(text)


if __name__ == "__main__":
    main()
