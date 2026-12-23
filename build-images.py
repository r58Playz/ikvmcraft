#!/usr/bin/env python3
"""build-images.py [-o DIR] [-j N] --minecraft VERSION | JAR... -- compile library jars into IKVM class images (loader/ClassImages.cs).

The libraries are those of a version of Minecraft with Fabric's newest loader for it, or the loader named (--minecraft 26.2:0.19.5), downloaded to jars/, or the jars given.

One image per jar, named as the jar is, its table of classes beside it (.classes), and an index.json that says which jar each one is for and which others it was
compiled against. A jar's classes that need a library which is not among the jars given are compiled to look it up when
they run, as ikvmc does for any missing class. Only the classes go in: the jar stays on the class path for its resources.
Images are kept in DIR (images/), so a second run compiles what is new, and all of DIR's are put where the page finds them: the
ones anyone may have in frontend/public/images, the others in frontend/private/images, which the dev server lays over it and no build
has (vite.config.ts). A large one is in parts, which frontend/src/dotnet/resources.js joins as it does the framework's (split-resources.py). $IKVMC names another ikvmc.dll (it must be built from
the same sources as the IKVM.Runtime that will read the image).
"""
import argparse, base64, concurrent.futures as cf, hashlib, json, re, shutil, struct, subprocess, sys, tempfile, urllib.request, uuid, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC, PRIVATE = ROOT / "frontend/public/images", ROOT / "frontend/private/images"
# Mojang's libraries, but for the ones it has put under a free licence (brigadier, datafixerupper)
MOJANG = re.compile(r"(authlib|blocklist|javabridge|jtracy|logging|patchy|realms|text2speech)-\d")
PART_SIZE = 20 << 20
JAVA_VERSION = 25  # what IKVM.Java implements: the classes a multi-release jar has for a newer one are not used


def download(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "ikvmcraft-build"}), timeout=60) as r:
        return r.read()


def libraries_of(version: str) -> list[Path]:
    """The jars Minecraft and Fabric's loader have on their class path, but for the libraries the app brings its own of (build-ikvmc.py always_replace)."""
    version, _, fabric = version.partition(":")
    manifest = json.loads(download("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json"))
    entry = next((v for v in manifest["versions"] if v["id"] == version), None) or sys.exit(f"Minecraft {version}: no such version")
    fabric = fabric or json.loads(download(f"https://meta.fabricmc.net/v2/versions/loader/{version}"))[0]["loader"]["version"]
    here = lambda lib: not (rules := lib.get("rules")) or [r["action"] for r in rules if r.get("os", {}).get("name", "linux") == "linux"][-1:] == ["allow"]
    wanted = []  # (path in a Maven repository, url, sha1)
    for lib in json.loads(download(entry["url"]))["libraries"]:
        if here(lib) and (artifact := lib.get("downloads", {}).get("artifact")) and len(lib["name"].split(":")) == 3:  # a fourth part: natives of a system
            wanted.append((artifact["path"], artifact["url"], artifact["sha1"]))
    for lib in json.loads(download(f"https://meta.fabricmc.net/v2/versions/loader/{version}/{fabric}/profile/json"))["libraries"]:
        group, name, v = lib["name"].split(":")
        path = f"{group.replace('.', '/')}/{name}/{v}/{name}-{v}.jar"
        wanted.append((path, lib["url"].rstrip("/") + "/" + path, lib.get("sha1")))

    jars = {}
    for path, url, sha1 in wanted:
        if path.startswith(("org/lwjgl/", "net/java/dev/jna/", "net/fabricmc/intermediary/")):
            continue
        jar = ROOT / "jars" / path.rsplit("/", 1)[-1]
        if not jar.exists() or sha1 and hashlib.sha1(jar.read_bytes()).hexdigest() != sha1:
            data = download(url)
            if sha1 and hashlib.sha1(data).hexdigest() != sha1:
                sys.exit(f"{url}: not the file its SHA-1 is of")
            jar.write_bytes(data)
        jars[path.rsplit("/", 2)[0]] = jar  # Fabric's version of one both have
    print(f"[images] Minecraft {version} with Fabric {fabric}: {len(jars)} libraries")
    return list(jars.values())


def as_the_app_changes_them(classes: dict[Path, dict[str, bytes]]) -> dict[Path, dict[str, bytes]]:
    """The classes its transformers change (loader/Transforms), which the built app says itself, in Node."""
    with tempfile.TemporaryDirectory() as tmp:
        out, given = Path(tmp) / "out", Path(tmp) / "given.json"

        def app(*args) -> str:
            subprocess.run([ROOT / "statics/emsdk/node/bin/node", "--experimental-wasm-exnref", "--stack-size=4000", ROOT / "prebuild/transform.mjs",
                            ROOT / "frontend/public", out, *args], stdout=subprocess.DEVNULL, check=True, timeout=120)
            return out.read_text()
        entries = {name.replace(".", "/") + ".class" for name in app().split("\n")}
        found = {e[:-6].replace("/", "."): (jar, e) for jar, c in classes.items() for e in c.keys() & entries}
        given.write_text(json.dumps({name: base64.b64encode(classes[jar][e]).decode() for name, (jar, e) in found.items()}))
        changed = {name: base64.b64decode(data) for name, data in json.loads(app(given)).items()}
    return {jar: {e: changed[name] for name, (j, e) in found.items() if j == jar and changed[name] != classes[jar][e]} for jar in classes}


def classes_of(jar: Path) -> dict[str, bytes]:
    """The jar's classes by entry name, a multi-release jar's as this Java version sees them."""
    out, best = {}, {}
    with zipfile.ZipFile(jar) as z:
        for name in z.namelist():
            if not name.endswith(".class") or name.endswith("module-info.class"):
                continue
            versioned = re.match(r"META-INF/versions/(\d+)/(.+)", name)
            version, entry = (int(versioned[1]), versioned[2]) if versioned else (0, name)
            if version <= JAVA_VERSION and version >= best.get(entry, -1):
                best[entry] = version
                out[entry] = z.read(name)
    return out


def class_references(data: bytes) -> set[str]:
    """Every class a class file names: its class constants and the types in its descriptors."""
    count, pos = struct.unpack_from(">H", data, 8)[0], 10
    utf8, classes, i = {}, [], 1
    while i < count:
        tag = data[pos]
        if tag == 1:
            n = struct.unpack_from(">H", data, pos + 1)[0]
            utf8[i] = data[pos + 3 : pos + 3 + n]
            pos += 3 + n
        elif tag in (7, 8, 16, 19, 20):
            if tag == 7:
                classes.append(struct.unpack_from(">H", data, pos + 1)[0])
            pos += 3
        elif tag == 15:
            pos += 4
        else:
            pos += 9 if tag in (5, 6) else 5
            if tag in (5, 6):
                i += 1
        i += 1
    names = {utf8[c].decode("utf-8", "replace").lstrip("[") for c in classes}
    names = {n[1:-1] if n.startswith("L") and n.endswith(";") else n for n in names}
    for s in utf8.values():
        if s[:1] in b"([L" and b";" in s:
            names.update(m.decode("utf-8", "replace") for m in re.findall(rb"L([^;<>()]+);", s))
    return names


def compile_image(jar: Path, classes: dict[str, bytes], refs: list[Path], out: Path) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        stripped = Path(tmp) / jar.name
        with zipfile.ZipFile(stripped, "w") as z:
            for entry, data in classes.items():
                z.writestr(entry, data)
        made = Path(tmp) / out.name
        args = ["-nojarstubs", "-classimage"] + [f"-r:{r}" for r in refs]
        run = subprocess.run(["bash", str(ROOT / "ikvmc.sh"), str(made), *args, str(stripped)], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if run.returncode or not made.exists():
            return run.stdout[-2000:]
        out.with_suffix(".log").write_text(run.stdout)  # what ikvmc could not link, which throws when it is reached
        shutil.move(made.with_suffix(".classes"), out.with_suffix(".classes"))
        shutil.move(made, out)
    return ""


def publish(images: Path) -> None:
    """Updates the served files in place: Vite serves its fallback page for the files of a directory made anew while it runs."""
    read = lambda name: json.loads((images / name).read_text()) if (images / name).exists() else []
    index, code = read("index.json"), read("code.json")
    ours = [e for e in index if e["jar"] != "*" and not MOJANG.match(e["jar"])]
    while missing := [e for e in ours if not set(e["refs"]) <= {Path(x["jar"]).stem for x in ours}]:  # the loader would not use it
        ours = [e for e in ours if e not in missing]
    files = lambda made: [images / (e["unit"] + x) for e in made for x in (".wasm", ".bin")]
    of_all = [e for e in code if not e.get("game")]
    lay_out(images, PUBLIC, ours, ours, of_all, files(of_all))
    # with what a session is measured with: the bodies one by one, and the methods it called
    lay_out(images, PRIVATE, [e for e in index if e not in ours], index, code, [f for x in ("unit-*.wasm", "unit-*.bin", "code-*.bin", "methods-*") for f in images.glob(x) if f not in files(of_all)])


def lay_out(images: Path, to: Path, entries: list[dict], index: list[dict], code: list[dict], more: list[Path]) -> None:
    """The files of some images and more, an index of these images and what else there is beside them, and one of the code there is (build-code.py)."""
    to.mkdir(parents=True, exist_ok=True)
    parts, kept = {}, set()

    def put(name: str, data: bytes) -> None:
        kept.add(name)
        file = to / name
        if not file.exists() or file.stat().st_size != len(data) or file.read_bytes() != data:
            file.write_bytes(data)

    for file in more:
        put(file.name, file.read_bytes())
    for entry in index:
        image = images / entry["file"]
        size = image.stat().st_size
        if size > PART_SIZE:
            parts[image.name] = {"size": size, "parts": -(-size // PART_SIZE)}
        if entry not in entries:
            continue
        put(image.with_suffix(".classes").name, image.with_suffix(".classes").read_bytes())
        data = image.read_bytes()
        if len(data) <= PART_SIZE:
            put(image.name, data)
        else:
            for i in range(parts[image.name]["parts"]):
                put(f"{image.name}{i}", data[i * PART_SIZE : (i + 1) * PART_SIZE])
    put("split-resources.json", (json.dumps(parts, indent=2) + "\n").encode())
    put("index.json", (json.dumps(index, indent=1) + "\n").encode())
    put("code.json", (json.dumps(code, indent=1) + "\n").encode())
    for file in to.iterdir():
        if file.name not in kept:
            file.unlink()


def mvid(assembly: Path) -> str:
    """The id of a build of a .NET assembly: ECMA-335 II.25 (PE file, CLI header, metadata root) and II.24.2.6 (the Module table's Mvid)."""
    d = assembly.read_bytes()
    u16, u32 = lambda o: struct.unpack_from("<H", d, o)[0], lambda o: struct.unpack_from("<I", d, o)[0]
    pe = u32(0x3C) + 4
    optional = pe + 20
    sections = [struct.unpack_from("<IIII", d, optional + u16(pe + 16) + 40 * i + 8) for i in range(u16(pe + 2))]
    at = lambda rva: next(raw + rva - va for size, va, rawsize, raw in sections if va <= rva < va + max(size, rawsize))
    root = at(u32(at(u32(optional + (96 if u16(optional) == 0x10B else 112) + 14 * 8)) + 8))
    o, streams = root + 16 + u32(root + 12) + 4, {}
    for _ in range(u16(o - 2)):
        end = d.index(b"\0", o + 8)
        streams[d[o + 8 : end].decode()] = root + u32(o)
        o += 8 + (end - o - 8) // 4 * 4 + 4
    tables = streams["#~"]
    module = tables + 24 + 4 * bin(struct.unpack_from("<Q", d, tables + 8)[0]).count("1")
    mvid_index = module + 2 + (4 if d[tables + 6] & 1 else 2)
    index = u32(mvid_index) if d[tables + 6] & 2 else u16(mvid_index)
    return uuid.UUID(bytes_le=d[streams["#GUID"] + 16 * (index - 1) :][:16]).hex


def ikvm_build() -> str:
    return "-".join(mvid(ROOT / "statics/ikvm" / x) for x in ("IKVM.Runtime.dll", "IKVM.Java.dll"))


def of_file(image: Path) -> dict:
    """What the loader goes by to tell that a file is this image and fits the app's IKVM."""
    return {"id": hashlib.sha256(image.read_bytes()).hexdigest()[:16], "size": image.stat().st_size,
            "ikvm": ikvm_build()}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("-o", "--out", type=Path, default=ROOT / "images")
    ap.add_argument("-j", "--jobs", type=int, default=4)
    ap.add_argument("--minecraft", metavar="VERSION[:LOADER]")
    ap.add_argument("jars", type=Path, nargs="*")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    jars = [*(libraries_of(args.minecraft) if args.minecraft else []), *args.jars] or ap.error("no jars")
    # a jar of annotations has nothing to run, and with an image others' would refer to its classes: Java leaves out an annotation whose class cannot be
    # loaded, as Fabric has it for all of the game's jars until the game starts, and IKVM only one it was not compiled with
    classes = {jar: c for jar, c in ((jar, classes_of(jar)) for jar in jars) if any(b"java/lang/annotation/Annotation" not in data for data in c.values())}
    changed = as_the_app_changes_them(classes)
    for jar in changed:
        classes[jar] |= changed[jar]
        for entry in changed[jar]:
            print(f"[images] {jar.name}: {entry} as the app changes it")
    owner = {entry[:-6]: jar for jar, c in classes.items() for entry in c}
    needs = {jar: {owner[n] for d in c.values() for n in class_references(d) if n in owner} - {jar} for jar, c in classes.items()}

    # two jars that need each other: the one compiled first looks the other's classes up when it runs
    order, state = [], {}
    def visit(jar: Path) -> None:
        state[jar] = 1
        for need in sorted(needs[jar]):
            if need not in state:
                visit(need)
            elif state[need] == 1:
                needs[jar] = needs[jar] - {need}
        state[jar] = 2
        order.append(jar)
    for jar in classes:
        if jar not in state:
            visit(jar)

    image = lambda jar: args.out / f"{jar.stem}.dll"
    index_file = args.out / "index.json"
    index = {e["jar"]: e for e in (json.loads(index_file.read_text()) if index_file.exists() else []) if (args.out / e["file"]).exists()}
    as_changed = {jar: {e[:-6].replace("/", "."): hashlib.sha256(d).hexdigest() for e, d in changed[jar].items()} for jar in classes}
    ikvm, made = ikvm_build(), set()

    def is_current(jar: Path) -> bool:
        """Whether its image was made from what it would be made from now."""
        entry = index.get(jar.name, {})
        return entry.get("ikvm") == ikvm and entry.get("changed") == as_changed[jar] and entry.get("refs") == sorted(r.stem for r in needs[jar]) and not needs[jar] & made
    done, failed, waiting, running = set(), set(), list(order), {}
    with cf.ThreadPoolExecutor(args.jobs) as pool:
        while waiting or running:
            for jar in [j for j in waiting if needs[j] <= done | failed]:
                waiting.remove(jar)
                needs[jar] = needs[jar] & done
                if is_current(jar):
                    done.add(jar)
                else:
                    running[pool.submit(compile_image, jar, classes[jar], [image(r) for r in sorted(needs[jar])], image(jar))] = jar
            if not running:
                continue
            for f in cf.wait(running, return_when=cf.FIRST_COMPLETED).done:
                jar = running.pop(f)
                error = f.result()
                (failed if error else done).add(jar)
                made.add(jar)
                print(f"[images] {jar.name}: {'FAILED' if error else f'{image(jar).stat().st_size >> 10} KB'}, {len(classes[jar])} classes, needs {sorted(r.stem for r in needs[jar])}{chr(10) + error if error else ''}", flush=True)

    index = {name: e for name, e in index.items() if name not in {jar.name for jar in jars if jar not in done}}
    index |= {jar.name: {"jar": jar.name, "file": image(jar).name, **of_file(image(jar)), "refs": sorted(r.stem for r in needs[jar]), "changed": as_changed[jar]}
              for jar in order if jar in done}
    index_file.write_text(json.dumps(list(index.values()), indent=1) + "\n")
    print(f"[images] {sum(map(len, changed.values()))} classes as the app changes them")
    print(f"[images] {len(done)} of {len(classes)} jars, {sum(image(j).stat().st_size for j in done) >> 20} MB, {len(failed)} failed -> {args.out}")
    if args.out == ROOT / "images":
        publish(args.out)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
