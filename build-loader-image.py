#!/usr/bin/env python3
"""build-loader-image.py NAME LOADER [--against NAME]... [--loads] LOG [LOG...] -- compile the classes one class loader defined into a class image (loader/ClassImages.cs).

LOADER is the class loader's class: net.minecraft.launchwrapper.LaunchClassLoader for a game Forge starts through LaunchWrapper, IkvmClassLoader for
the app's own. --against names the images of the loaders it delegates to, which are made first: what they define is not in this one. --loads is for a loader
that has to see each class when a JVM would ask for it, as LaunchClassLoader, whose transformers are registered one after another as the game starts:
compiled code otherwise comes to a class without its loader. Each LOG is the
console of a session of the same game and mods run with IKVM_CLASS_IMAGE_PRINT=1, which prints every class such a loader defined, as it was defined.
Name them oldest first: of a class they defined from different bytes the last one's are taken (the app, or a mod's cache, had changed), and one that
goes back to what it was before differs from a start to the next: it is left out, to be translated as ever. A session that itself used an image prints
only what that did not have: name the ones it was made from too.

The image holds the game's code and its mods', so it is for your own use, and for this very set of mods. It goes to images/ and frontend/public/images,
both ignored by git. Select it with IKVM_GAME_IMAGE=NAME.dll (those of several loaders separated by commas). The runtime reads it on demand,
outside its memory: it is served as the app's own assemblies are, webcil in a wasm module.
"""
import argparse, collections, hashlib, importlib.util, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
args = argparse.ArgumentParser()
args.add_argument("name"), args.add_argument("loader"), args.add_argument("--against", action="append", default=[]), args.add_argument("--loads", action="store_true"), args.add_argument("logs", nargs="+")
args = args.parse_args()
name, loader, logs = args.name, args.loader, args.logs
sys.path.insert(0, str(ROOT))
import classlog  # noqa: E402

spec = importlib.util.spec_from_file_location("images", ROOT / "build-images.py")
images = importlib.util.module_from_spec(spec)
spec.loader.exec_module(images)

out = ROOT / "images"
out.mkdir(exist_ok=True)
sessions, bundles, classes, seen = set(), set(), {}, collections.Counter()
varying, changed = set(), {}
for log in logs:
    with open(log, errors="replace") as f:
        for line in f:
            if "IKVM_CLASS\t" not in line:
                sessions |= set(re.findall(r"\[ClassImages\] made with session=(\w+)", line))
                bundles |= set(re.findall(r"ikvmc bundle active: (\S+)", line))
    here = {}
    for c, by, _, data in classlog.classes(log):
        if by == loader and not re.search(r"\.\$Proxy\d+$", c):  # a proxy is named by the number it was made as, which is another's in another session
            here[c] = data
    print(f"[loader image] {log}: {len(here)} classes")
    for c, data in here.items():
        seen[c] += 1
        if classes.setdefault(c, data) != data:
            changed.setdefault(c, []).append(classes[c])
            if data in changed[c]:
                varying.add(c)
            classes[c] = data
if len(sessions) != 1:
    sys.exit(f"the logs are of {len(sessions)} sets of mods: {', '.join(sorted(sessions))}")
for c in varying:
    del classes[c]
by_package = collections.Counter(".".join(c.split(".")[:3]) for c in varying)
print(f"[loader image] {len(classes)} classes, {sum(n > 1 for n in seen.values())} of them in more than one session; {len(changed)} changed ({', '.join(sorted(changed)[:6])}), "
      f"{len(varying)} differ from one start to the next and are left out: {by_package.most_common(12)}")

image = out / f"{name}.dll"
image.unlink(missing_ok=True)
index_file = out / "index.json"
index = json.loads(index_file.read_text()) if index_file.exists() else []
against = {Path(e["file"]).stem: e for e in index if Path(e["file"]).stem in args.against}
if missing := set(args.against) - against.keys():
    sys.exit(f"there is no image {', '.join(sorted(missing))}")
refs = [out / e["file"] for e in against.values()] + [ROOT / "statics" / f"{b}.dll" for b in sorted(bundles)]
print(f"[loader image] against {', '.join(p.stem for p in refs)}")
error = images.compile_image(Path(f"{name}.jar"), {c.replace(".", "/") + ".class": d for c, d in classes.items()}, refs, image, ["-classimageloads"] if args.loads else [])
if error:
    sys.exit(error)
module = out / f"{name}.wasm"
module.write_bytes(images.webcil(image.read_bytes()))
index = [e for e in index if e["file"] != image.name] + [{
    "jar": "*" + loader, "file": image.name, **images.of_file(image), "session": sessions.pop(), "refs": sorted(against), "against": hashlib.sha256("\n".join(against[a]["id"] for a in sorted(against)).encode()).hexdigest()[:16],
    "module": f"{name}.{hashlib.sha256(module.read_bytes()).hexdigest()[:12]}.wasm"}]
index_file.write_text(json.dumps(index, indent=1) + "\n")
images.publish(out)
print(f"[loader image] {image.name}: {image.stat().st_size >> 20} MB, module {module.stat().st_size >> 20} MB")
