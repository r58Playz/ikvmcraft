#!/usr/bin/env python3
"""build-game-image.py NAME LOG [JAR...] -- compile the classes a session translated into one class image (loader/ClassImages.cs).

LOG is the console of a session run with IKVM_CLASS_IMAGE_PRINT=1 and the library images: every class Fabric's loader defined
that no image had, as it was defined, after the app's transforms and Mixin; and once the game has started, those mods change
that it did not define ("[ClassImages] of N classes mods change ..." says the session is complete). A JAR's (the game's, a
mod's) other classes are added as the jar has them. So are those of a jar in a mod's jar, if the session took classes from
that very version of it. If mods change a class of a library that has an image, its jar is taken from jars/, or given as a JAR: its
classes that refer to those, themselves or through others, go into this image, as in the library's they name the unchanged ones. The image holds the game's own code and its mods', so it is for your own use: it goes to images/ and
frontend/private/images, both ignored by git, and into a build only with `make publish GAME_IMAGES=1`. Select it with IKVM_GAME_IMAGE=NAME.dll. It is for one set of mods: the loader
leaves it alone where the game, Fabric, a mod's file or the mixins that apply are not those of the session.
"""
import hashlib, importlib.util, io, json, re, sys, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.argv, (name, log, *jars) = sys.argv[:1], sys.argv[1:]
sys.path.insert(0, str(ROOT))
import classlog  # noqa: E402

spec = importlib.util.spec_from_file_location("images", ROOT / "build-images.py")
images = importlib.util.module_from_spec(spec)
spec.loader.exec_module(images)

out = ROOT / "images"
# a proxy of Java's is named by the number it was made as, which is another's in another session, and no class refers to it by name
classes = {c: (source, data) for c, loader, source, data in classlog.classes(log) if "Knot" in loader and not re.search(r"\.\$Proxy\d+$", c)}
text = Path(log).read_text(errors="replace")
changed = {c for some in re.findall(r"\[ClassImages\] changed ([^\"\n]+)", text) for c in some.split()}
if not re.search(r"\[ClassImages\] of \d+ classes mods change", text):
    sys.exit(f"{log}: the session ended before it had printed the classes mods change")
made_with = lambda what: re.findall(rf"\[ClassImages\] made with {what}=(\w+)", text)
if not made_with("session") or not made_with("mixins"):
    sys.exit(f"{log}: it does not say which mods and mixins it was recorded with")
transformed = set(" ".join(re.findall(r"\[ClassImages\] transformed ([^\"\n]+)", text)).split())  # by the app itself
by_app = {c: hashlib.sha256(d).hexdigest() for c, loader, _, d in classlog.classes(log) if "IkvmClassLoader" in loader and c in transformed}
session = {c: d for c, (_, d) in classes.items()}
seen, unlike, taken = len(classes), {}, set()


sources = {source.rsplit("/", 1)[-1] for source, _ in classes.values()}


def unpacked(mod: dict, source: str) -> bool:
    """Whether a file is what Fabric unpacks a mod's jar as: ID-VERSION-<hash>.jar, of a longer name the first and last 32 characters."""
    end = re.search(r"-[0-9a-f]{1,16}\.jar$", source)
    if not end:
        return False
    name = re.sub(r"[^\w.+-]", "-", f"{mod.get('id')}-{mod.get('version')}") + end[0]
    return source == (name if len(name) <= 64 else name[:32] + name[-32:])


def add(name: str, jar, nested: bool, library=False) -> None:
    with zipfile.ZipFile(jar) as z:
        mod = json.loads(z.read("fabric.mod.json"), strict=False) if "fabric.mod.json" in z.namelist() else {}
        inner = [(e["file"], io.BytesIO(z.read(e["file"]))) for e in mod.get("jars", []) if e["file"] in z.namelist()]
    if nested:  # of several versions of a mod Fabric takes one
        if not (found := {s for s in sources if unpacked(mod, s)}):
            return
        taken.update(found)
    here = {} if library else {e[:-6].replace("/", "."): d for e, d in images.classes_of(jar).items()}
    differ = [c for c, d in here.items() if c in session and c not in changed and session[c] != d]
    if differ:
        unlike[name] = differ
    for c, d in here.items():
        if c not in changed:
            classes.setdefault(c, (name, d))
    for file, data in inner:
        add(file.rsplit("/", 1)[-1], data, True)


index = json.loads((out / "index.json").read_text())
libraries = {e["jar"][:-4]: e for e in index if e["jar"] != "*"}
for jar in map(Path, jars):
    add(jar.name, jar, False, jar.stem in libraries)
for name_, differ in unlike.items():
    print(f"[game image] {name_}: {len(differ)} classes are not as the jar has them, and no mod is known to change them: {', '.join(differ[:5])}")
if absent := {s for s in sources if re.search(r"-[0-9a-f]{13,16}\.jar$", s)} - taken:
    print(f"[game image] {len(absent)} jars the mods bring are not in those given, only what the session used of them is: {', '.join(sorted(absent))}")
stem = lambda source: source.rsplit("/", 1)[-1].removesuffix(".jar")
as_library = {}  # those a library's image has as the app changes them now
for lib in libraries.values():
    for c, sha in lib.get("changed", {}).items():
        if c in classes and hashlib.sha256(classes[c][1]).hexdigest() == sha:
            as_library[c] = classes.pop(c)

# the libraries' classes that refer to those in this image. Not of the libraries Fabric's loader has its parent load, which see the parent's
loaded_by = {}
for lib, loader in re.findall(r"\[IKVM classimage\] (\S+) for (\S+?)@", text):
    loaded_by.setdefault(lib, set()).add("Knot" in loader)
used = set(re.findall(r"\[ClassImages\] using ([^\s\"]+)", text))
given = {jar.stem: jar for jar in [*(ROOT / "jars").glob("*.jar"), *map(Path, jars)]}  # jars/: those the libraries' images were made of
rest = {}
for lib in used & libraries.keys():
    if loaded_by.get(lib) != {False}:
        if lib in given:
            rest |= {e[:-6].replace("/", "."): (given[lib].name, d) for e, d in images.classes_of(given[lib]).items() if e[:-6].replace("/", ".") not in classes}
        elif any(stem(source) == lib for source, _ in classes.values()):
            sys.exit(f"mods change classes of {lib}.jar, which is neither in jars/ nor among those given")
referrers = {}
for c, (_, d) in rest.items():
    for n in images.class_references(d):
        referrers.setdefault(n.replace("/", "."), set()).add(c)
todo, closed = [c for c, (source, _) in classes.items() if stem(source) in libraries], 0
while todo:
    for c in referrers.pop(todo.pop(), ()):
        if c not in classes:
            if c in libraries[stem(rest[c][0])].get("changed", {}) and c not in as_library:
                sys.exit(f"{c} refers to a class mods change and is changed by the app itself, but the session did not define it")
            classes[c] = as_library.get(c, rest[c])
            todo.append(c)
            closed += 1

if without := {jar.stem for jar in map(Path, jars)} & libraries.keys() - used:
    sys.exit(f"{log}: recorded while the images of {len(without)} libraries were not in use ({', '.join(sorted(without)[:4])}): "
             "build those first (build-images.py), for the IKVM the app has, and record the session again")

owns = sorted(c for c, (source, _) in classes.items() if stem(source) in libraries)

refs = {lib for lib in libraries if lib in used}
image = out / f"{name}.dll"
image.unlink(missing_ok=True)
# not the libraries the app brings of which the session's classes came from the class path all the same (JNA): two copies, of two versions
prefixes = {b["assemblyName"]: tuple(b["prefixes"]) for b in json.loads((ROOT / "loader/ikvmc-manifest.g.json").read_text())["bundles"]}
statics = [p for p in sorted((ROOT / "statics").glob("ikvmc_*.dll")) if not any(c.startswith(prefixes.get(p.stem, ())) for c in classes)]
error = images.compile_image(Path(f"{name}.jar"), {c.replace(".", "/") + ".class": d for c, (_, d) in classes.items()},
                             [out / libraries[r]["file"] for r in sorted(refs)] + statics, image)
if error:
    sys.exit(error)
index = [e for e in index if e["file"] != image.name] + [{
    "jar": "*", "file": image.name, **images.of_file(image), "session": made_with("session")[0], "mixins": sorted(set(made_with("mixins"))),
    "lacks": sorted(set(re.findall(r"\[ClassImages\] (\S+) cannot be made", text))),
    "refs": sorted(refs), "against": hashlib.sha256("\n".join(libraries[r]["id"] for r in sorted(refs)).encode()).hexdigest()[:16], "owns": owns,
    "changed": {c: by_app.get(c, "") for c in sorted(transformed) if c in classes}}]  # "": a mod's, which the app's loader does not find
(out / "index.json").write_text(json.dumps(index, indent=1) + "\n")
images.publish(out)
absent = changed - classes.keys()
print(f"[game image] mods change {len(changed)} classes, {len(absent)} of which are not in it{': ' + ', '.join(sorted(absent)[:8]) if absent else ''}")
print(f"[game image] {image.name}: {len(classes)} classes, {seen} of them the session's ({len(owns)} of libraries that have an image, {closed} of them for what they refer to), {image.stat().st_size >> 20} MB, against {len(refs)} library images")
