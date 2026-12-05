#!/usr/bin/env python3
"""Prepare the legacy-only LWJGLX + WASM LWJGL3 jar. No game files are bundled.

Requires a JDK 17+ (javac/java on PATH), like the rest of the Java build. The
pinned third-party jar and all generated output stay in ignored statics/.
"""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "build-tools" / "MergeLwjglCompat.java"
LWJGLX_URL = "https://github.com/Fox2Code/lwjglx/releases/download/v0.29/lwjglx-v0.29.jar"
LWJGLX_SHA256 = "d29d5a65988b001dd83d474cd1a1ecb659f353b2ebab5877454cd7d19c1a08bf"
EXPORTS = ["--add-exports", "java.base/jdk.internal.org.objectweb.asm=ALL-UNNAMED",
           "--add-exports", "java.base/jdk.internal.org.objectweb.asm.tree=ALL-UNNAMED",
           "--add-exports", "java.base/jdk.internal.org.objectweb.asm.commons=ALL-UNNAMED"]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare() -> Path:
    statics = ROOT / "statics"
    statics.mkdir(exist_ok=True)
    wasm = statics / "lwjgl3.jar"
    bridge = statics / "lwjglx-v0.29.jar"
    target = statics / "lwjgl2-compat.jar"
    stamp = statics / "lwjgl2-compat.sha256"
    if not wasm.is_file():
        raise FileNotFoundError(f"Missing {wasm}; run make statics first.")
    if not bridge.exists() or digest(bridge) != LWJGLX_SHA256:
        temporary = bridge.with_suffix(".download")
        try:
            urllib.request.urlretrieve(LWJGLX_URL, temporary)
            if digest(temporary) != LWJGLX_SHA256:
                raise ValueError("LWJGLX checksum mismatch; refusing to use the downloaded jar.")
            temporary.replace(bridge)
        finally:
            temporary.unlink(missing_ok=True)
    fingerprint = ":".join([digest(wasm), digest(bridge), digest(SOURCE)])
    if target.exists() and stamp.exists() and stamp.read_text() == fingerprint:
        return target
    if not shutil.which("javac") or not shutil.which("java"):
        raise RuntimeError("The legacy bridge needs a JDK 17+ with javac and java on PATH.")
    classes = statics / "compat-tools"
    classes.mkdir(exist_ok=True)
    subprocess.run(["javac", *EXPORTS, "-d", str(classes), str(SOURCE)], check=True)
    temporary = target.with_suffix(".tmp.jar")
    try:
        subprocess.run(["java", *EXPORTS, "-cp", str(classes), "MergeLwjglCompat",
                        str(wasm), str(bridge), str(temporary)], check=True)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    # ikvmc.sh reuses existing DLLs. Invalidate ONLY the legacy assembly when
    # its inputs changed; never reuse a DLL built from a different merged jar.
    (statics / "ikvmc_lwjgl2-compat.dll").unlink(missing_ok=True)
    stamp.write_text(fingerprint)
    return target


def test() -> None:
    """Exercise native preservation/initializer isolation without downloading jars."""
    if not shutil.which("javac") or not shutil.which("java"):
        raise RuntimeError("The bridge tests need a JDK 17+ with javac and java on PATH.")
    with tempfile.TemporaryDirectory(prefix="tcmcraft-lwjgl-test-") as directory:
        subprocess.run(["javac", *EXPORTS, "-d", directory, str(SOURCE),
                        str(SOURCE.with_name("MergeLwjglCompatTest.java"))], check=True)
        subprocess.run(["java", "-Xverify:all", *EXPORTS, "-cp", directory,
                        "MergeLwjglCompatTest"], check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", nargs="?", default="prepare", choices=["prepare", "test"])
    arguments = parser.parse_args()
    if arguments.command == "test":
        test()
    else:
        print(prepare())
