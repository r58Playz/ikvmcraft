"""The classes a session printed (IKVM_CLASS_IMAGE_PRINT=1): (name, loader, code source, bytes), for build-game-image.py."""
import base64, collections, re


def classes(log: str) -> list[tuple[str, str, str, bytes]]:
    parts, out, bad = collections.defaultdict(dict), [], 0
    head = re.compile(r"(\d+)\t(\d+)\t(\d+)\t([^\"]*)")
    with open(log, errors="replace") as f:
        for line in f:
            # two threads' lines can end up in one
            for record in line.rstrip("\n").split("IKVM_CLASS\t")[1:]:
                m = head.match(record)
                if not m:
                    bad += 1
                    continue
                i, piece, n = int(m[1]), int(m[2]), int(m[3])
                parts[i][piece] = m[4]
                if len(parts[i]) < n:
                    continue
                text = "".join(p for _, p in sorted(parts.pop(i).items())).split("\t")
                try:
                    name, loader, source, data = text
                    data = base64.b64decode(data, validate=True)
                    if data[:4] != b"\xca\xfe\xba\xbe":
                        raise ValueError
                    out.append((name, loader, source, data))
                except ValueError:
                    bad += 1
    if bad or parts:
        print(f"{log}: {bad} classes unreadable, {len(parts)} incomplete")
    return out
