#!/usr/bin/env python3
r"""build-code.py [NAME...] -- the JIT's code of .NET, IKVM and the libraries, for starts to use in place of compiling it.

Without arguments: images/unit-base.*, a part of the build. The app itself makes it, run in Node (prebuild/): the JIT is in the app, and so are
the addresses its code has in it. So this comes after the app's build and is for no other, and it has the settings the page starts the app with
(frontend/src/dotnet/settings.ts). prebuild/methods.txt says of which methods: those that starts were seen to compile.

NAME is a game image (build-game-image.py): images/unit-NAME.* has also the code of what images/NAME.methods lists of it. That is the game's code,
so as its image it goes into no build.

To list what a start compiles, take the console of one with MONO_WASM_JIT_CODE_IMAGE=5 (LOG), where codeimage.py is the runtime's:
    codeimage.py names prebuild/methods.txt '^(?!.*\bgame-)' LOG
    codeimage.py names images/NAME.methods '\bNAME\b' LOG

images/code.json says which there are; the page takes the one for its build and the game image it is told to use (frontend/src/dotnet/code.ts).
"""
import importlib.util, json, os, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
IMAGES = ROOT / "images"
METHODS = ROOT / "prebuild/methods.txt"
MAX_FILE = 25 << 20
TOOL = os.environ.get("CODEIMAGE", ROOT / "statics/dotnet/codeimage/ledger/codeimage.py")  # of the runtime, from its zip

spec = importlib.util.spec_from_file_location("images", ROOT / "build-images.py")
images = importlib.util.module_from_spec(spec)
spec.loader.exec_module(images)


def app() -> str:
    """The build: the main module's name, which has a hash of it."""
    return next((ROOT / "frontend/public/_framework").glob("dotnet.native.*.wasm*")).name.split(".wasm")[0] + ".wasm"


def class_images(game: str | None) -> list[Path]:
    """The library images, and the game's, each after those it refers to. Without a game what is made of them is published, so Mojang's own are not among them."""
    index = json.loads((IMAGES / "index.json").read_text()) if (IMAGES / "index.json").exists() else []
    index = {Path(e["file"]).stem: e for e in index if (game or not images.MOJANG.match(e["jar"])) and (e["jar"] != "*" or Path(e["file"]).stem == game)}
    if game and game not in index:
        sys.exit(f"{game}: no such image")
    order = {}

    def visit(name: str) -> None:
        if name in index and name not in order:
            order[name] = None  # before its own, should two refer to each other
            for ref in index[name]["refs"]:
                visit(ref)
            order[name] = order.pop(name)
    for name in index:
        visit(name)
    return [IMAGES / index[name]["file"] for name in order]


def make(game: str | None) -> dict:
    name = game or "base"
    code = IMAGES / f"code-{name}.bin"
    with tempfile.TemporaryDirectory() as tmp:
        names, log = Path(tmp) / "names", Path(tmp) / "log"
        names.write_text(METHODS.read_text() + ((IMAGES / f"{game}.methods").read_text() if game else ""))
        with open(log, "w") as f:
            subprocess.run([ROOT / "statics/emsdk/node/bin/node", "--experimental-wasm-exnref", "--stack-size=4000", ROOT / "prebuild/compile.mjs",
                            ROOT / "frontend/public", names, *class_images(game)], stdout=f, check=True, timeout=600)
        subprocess.run([sys.executable, TOOL, "pack", code, log], check=True)
    before = {*IMAGES.glob(f"unit-{name}.*")}
    made = subprocess.run([sys.executable, TOOL, "unit", code, IMAGES / f"unit-{name}"], check=True, stdout=subprocess.PIPE, text=True).stdout
    print(made, end="")
    unit = Path(made.split(".wasm:")[0]).name
    if (size := (IMAGES / f"{unit}.wasm").stat().st_size) > MAX_FILE:  # in parts, a browser would not keep what it compiled of it
        print(f"WARNING: {unit}.wasm has {size / 2**20:.1f} MiB, and Cloudflare Pages takes files of up to 25", file=sys.stderr)
    for file in before - {IMAGES / f"{unit}.wasm", IMAGES / f"{unit}.bin"}:
        file.unlink()
    return {"unit": unit, "app": app()} | ({"game": f"{game}.dll"} if game else {})


def main() -> int:
    if sys.argv[1:2] in (["-h"], ["--help"]):
        print(__doc__)
        return 0
    IMAGES.mkdir(exist_ok=True)
    file = IMAGES / "code.json"
    for game in sys.argv[1:] or [None]:
        made = make(game)
        index = [e for e in (json.loads(file.read_text()) if file.exists() else []) if e["app"] == made["app"] and e.get("game") != made.get("game")]
        file.write_text(json.dumps([*index, made], indent=1) + "\n")
    images.publish(IMAGES)
    return 0


if __name__ == "__main__":
    sys.exit(main())
