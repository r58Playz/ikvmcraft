#!/usr/bin/env python3
"""Expose bounded failure tails through GitHub's API-readable annotations.

GitHub truncates each annotation at 4096 characters. Splitting before emitting
preserves the actual exception at the end instead of cutting it off mid-stack.
"""

import argparse
from pathlib import Path


def escape(value):
    return value.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--title", required=True)
    parser.add_argument("--tail", type=int, default=12000)
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args()
    texts = []
    for name in args.paths:
        path = Path(name)
        files = sorted(path.rglob("*.txt")) if path.is_dir() else [path]
        texts.extend(file.read_text(errors="replace") for file in files if file.is_file())
    message = "\n".join(texts)[-args.tail:]
    for offset in range(0, len(message), 3000):
        print(f"::error title={args.title} ({offset // 3000 + 1})::{escape(message[offset:offset + 3000])}")


if __name__ == "__main__":
    main()
