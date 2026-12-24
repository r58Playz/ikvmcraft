#!/usr/bin/env python3
"""build-images.py [-o DIR] [-j N] JAR... -- compile library jars into IKVM class images (loader/ClassImages.cs).

One image per jar, named as the jar is, its table of classes beside it (.classes), and an index.json that says which jar each one is for and which others it was
compiled against. A jar's classes that need a library which is not among the jars given are compiled to look it up when
they run, as ikvmc does for any missing class. Only the classes go in: the jar stays on the class path for its resources.
Images are kept in DIR (images/), so a second run compiles what is new, and all of DIR's are published to
frontend/public/images: a large one in parts, which frontend/src/dotnet/resources.js joins as it does the framework's
(split-resources.py). $IKVMC names another ikvmc.dll (it must be built from
the same sources as the IKVM.Runtime that will read the image).
"""
import argparse, concurrent.futures as cf, hashlib, io, json, re, shutil, struct, subprocess, sys, tempfile, uuid, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT / "frontend/public/images"
PART_SIZE = 20 << 20
JAVA_VERSION = 25  # what IKVM.Java implements: the classes a multi-release jar has for a newer one are not used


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


def compile_image(jar: Path, classes: dict[str, bytes], refs: list[Path], out: Path, options: list[str] = []) -> str:
    with tempfile.TemporaryDirectory() as tmp:
        stripped = Path(tmp) / jar.name
        with zipfile.ZipFile(stripped, "w") as z:
            for entry, data in classes.items():
                z.writestr(entry, data)
        made = Path(tmp) / out.name
        args = ["-nojarstubs", "-classimage"] + options + [f"-r:{r}" for r in refs]
        run = subprocess.run(["bash", str(ROOT / "ikvmc.sh"), str(made), *args, str(stripped)], cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if run.returncode or not made.exists():
            return run.stdout[-2000:]
        out.with_suffix(".log").write_text(run.stdout)  # what ikvmc could not link, which throws when it is reached
        shutil.move(made.with_suffix(".classes"), out.with_suffix(".classes"))
        shutil.move(made, out)
    return ""


def publish(images: Path) -> None:
    """Updates the served files in place: Vite serves its fallback page for the files of a directory made anew while it runs."""
    PUBLIC.mkdir(parents=True, exist_ok=True)
    index, parts, kept = json.loads((images / "index.json").read_text()), {}, set()

    def put(name: str, data: bytes) -> None:
        kept.add(name)
        file = PUBLIC / name
        if not file.exists() or file.stat().st_size != len(data) or file.read_bytes() != data:
            file.write_bytes(data)

    for code in images.glob("*.bin"):  # code compiled in an earlier session (MONO_WASM_JIT_CODE_IMAGE_FILE)
        put(code.name, code.read_bytes())
    for entry in index:
        image = images / entry["file"]
        put(image.with_suffix(".classes").name, image.with_suffix(".classes").read_bytes())
        # one the runtime reads on demand is served as the module the page gives it (build-loader-image.py), and not as the assembly
        name, data = (entry["module"], image.with_suffix(".wasm").read_bytes()) if entry.get("module") else (image.name, image.read_bytes())
        if len(data) <= PART_SIZE:
            put(name, data)
            continue
        chunks = [data[i : i + PART_SIZE] for i in range(0, len(data), PART_SIZE)]
        for i, chunk in enumerate(chunks):
            put(f"{name}{i}", chunk)
        parts[name] = {"size": len(data), "parts": len(chunks)}
    put("split-resources.json", (json.dumps(parts, indent=2) + "\n").encode())
    put("index.json", (json.dumps(index, indent=1) + "\n").encode())
    for file in PUBLIC.iterdir():
        if file.name not in kept:
            file.unlink()


# dotnet-runtime's WebcilWasmWrapper.cs: the module before and after its data section
WRAPPER = (bytes.fromhex(
    "0061736d0100000001100360017f0060027f7f0060037f7f7f000215010677656263696c066d656d6f7279020301808004030403000102060b027f0041000b7f"
    "0041000b0752050d77656263696c56657273696f6e03000a77656263696c53697a6503010d67657457656263696c53697a6500001067657457656263696c5061"
    "796c6f616400010e67657457656263696c52616e676500020c01020a28030c00200041004104fc0800000b0c00200041002001fc0801000b0c00200020012002"
    "fc0801000b"), bytes.fromhex("001b046e616d650214020001000764657374507472010200016401016e"))


def webcil(assembly: bytes) -> bytes:
    """The assembly as the runtime reads it on demand, outside its memory: webcil in a wasm module (dotnet-runtime's WebcilConverter.cs, WebcilWasmWrapper.cs)."""
    u16, u32 = lambda o: struct.unpack_from("<H", assembly, o)[0], lambda o: struct.unpack_from("<I", assembly, o)[0]
    align = lambda n, to: (n + to - 1) // to * to
    pe = u32(0x3C) + 4
    optional, count = pe + 20, u16(pe + 2)
    directory = lambda i: struct.unpack_from("<II", assembly, optional + (96 if u16(optional) == 0x10B else 112) + 8 * i)
    out = bytearray(b"WbIL" + struct.pack("<HHHHIIII", 0, 0, count, 0, *directory(14), 0, 0))  # without its debug directory, whose file offsets would change
    at, bodies = align(len(out) + 16 * count, 16), []
    for i in range(count):
        size, address, raw_size, raw = struct.unpack_from("<IIII", assembly, optional + u16(pe + 16) + 40 * i + 8)
        out += struct.pack("<IIII", size, address, raw_size, at)
        bodies.append((at, assembly[raw : raw + raw_size]))
        at = align(at + raw_size, 16)
    for at, body in bodies:
        out += bytes(at - len(out)) + body

    def leb(n: int) -> bytes:
        b = bytearray()
        while True:
            b.append(n & 0x7F | (0x80 if n > 0x7F else 0))
            n >>= 7
            if not n:
                return bytes(b)

    prefix, suffix = WRAPPER
    size = leb(len(out))
    head = lambda pad: b"\x02\x01" + bytes([4 + pad]) + struct.pack("<I", len(out)) + bytes(pad) + b"\x01" + size
    pad = -(len(prefix) + 1 + len(leb(len(head(0)) + len(out))) + len(head(0))) % 4
    data = head(pad) + out
    module = prefix + b"\x0b" + leb(len(data)) + data + suffix
    assert (len(prefix) + 1 + len(leb(len(data))) + len(head(pad))) % 4 == 0
    return module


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


def of_file(image: Path) -> dict:
    """What the loader goes by to tell that a file is this image and fits the app's IKVM."""
    return {"id": hashlib.sha256(image.read_bytes()).hexdigest()[:16], "size": image.stat().st_size,
            "ikvm": "-".join(mvid(ROOT / "statics/ikvm" / x) for x in ("IKVM.Runtime.dll", "IKVM.Java.dll"))}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("-o", "--out", type=Path, default=ROOT / "images")
    ap.add_argument("-j", "--jobs", type=int, default=4)
    ap.add_argument("--session", type=Path, help="console of a session run with IKVM_CLASS_IMAGE_PRINT=1: a class the app's transforms change is compiled as it was defined there")
    ap.add_argument("jars", type=Path, nargs="+")
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    classes = {jar: c for jar in args.jars if (c := classes_of(jar))}
    changed = {jar: {} for jar in classes}
    if args.session:
        import classlog
        defined = {(source.rsplit("/", 1)[-1], name.replace(".", "/") + ".class"): data for name, _, source, data in classlog.classes(str(args.session))}
        for jar, c in classes.items():
            changed[jar] = {e: d for e in c if (d := defined.get((jar.name, e), c[e])) != c[e]}
            c |= changed[jar]
            for entry in changed[jar]:
                print(f"[images] {jar.name}: {entry} as the app changes it")
    if args.session and not any(changed.values()):  # Fabric's loader and Mixin are among them, always
        sys.exit(f"{args.session}: it has none of the classes the app changes: was it ended before it had printed them?")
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
    done, failed, waiting, running = set(), set(), list(order), {}
    with cf.ThreadPoolExecutor(args.jobs) as pool:
        while waiting or running:
            for jar in [j for j in waiting if needs[j] <= done | failed]:
                waiting.remove(jar)
                needs[jar] = needs[jar] & done
                if image(jar).exists():
                    done.add(jar)
                else:
                    running[pool.submit(compile_image, jar, classes[jar], [image(r) for r in sorted(needs[jar])], image(jar))] = jar
            if not running:
                continue
            for f in cf.wait(running, return_when=cf.FIRST_COMPLETED).done:
                jar = running.pop(f)
                error = f.result()
                (failed if error else done).add(jar)
                print(f"[images] {jar.name}: {'FAILED' if error else f'{image(jar).stat().st_size >> 10} KB'}, {len(classes[jar])} classes, needs {sorted(r.stem for r in needs[jar])}{chr(10) + error if error else ''}", flush=True)

    index_file = args.out / "index.json"
    index = {e["jar"]: e for e in (json.loads(index_file.read_text()) if index_file.exists() else []) if (args.out / e["file"]).exists()}
    index |= {jar.name: {"jar": jar.name, "file": image(jar).name, **of_file(image(jar)), "refs": sorted(r.stem for r in needs[jar]),
                         "changed": {e[:-6].replace("/", "."): hashlib.sha256(d).hexdigest() for e, d in changed[jar].items()}} for jar in order if jar in done}
    index_file.write_text(json.dumps(list(index.values()), indent=1) + "\n")
    print(f"[images] {sum(map(len, changed.values()))} classes as the app changes them")
    print(f"[images] {len(done)} of {len(classes)} jars, {sum(image(j).stat().st_size for j in done) >> 20} MB, {len(failed)} failed -> {args.out}")
    if args.out == ROOT / "images":
        publish(args.out)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
