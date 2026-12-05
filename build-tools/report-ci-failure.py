#!/usr/bin/env python3
"""Expose bounded failure tails through GitHub's API-readable annotations.

GitHub truncates each annotation at 4096 characters. Splitting before emitting
preserves the actual exception instead of cutting it off mid-stack. Playwright
body attachments live base64-encoded in results.json, not in separate .txt
files; prioritize that real runtime output over the runner's timeout summary.
"""

import argparse
import base64
import binascii
import json
from pathlib import Path


def escape(value):
    return value.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def text_attachments(value):
    if isinstance(value, dict):
        entries = value.get("attachments")
        for attachment in entries if isinstance(entries, list) else []:
            if not isinstance(attachment, dict):
                continue
            content_type = attachment.get("contentType", "")
            if not isinstance(content_type, str) or not content_type.startswith("text/"):
                continue
            body = attachment.get("body")
            if isinstance(body, str):
                try:
                    decoded = base64.b64decode(body, validate=True).decode(errors="replace")
                except (ValueError, binascii.Error):
                    continue
                yield f"\n--- {attachment.get('name', 'text attachment')} ---\n{decoded}"
        for name, child in value.items():
            if name != "attachments":
                yield from text_attachments(child)
    elif isinstance(value, list):
        for child in value:
            yield from text_attachments(child)


def runtime_excerpt(text, limit):
    if len(text) <= limit:
        return text
    marker = "\n... runtime output elided ...\n"
    head = (limit - len(marker)) // 3
    return text[:head] + marker + text[-(limit - len(marker) - head):]


def collect_text(paths, limit=12000):
    plain, attachments = [], []
    for name in paths:
        path = Path(name)
        files = sorted(path.rglob("*.txt")) + sorted(path.rglob("*.json")) if path.is_dir() else [path]
        for file in files:
            if not file.is_file():
                continue
            text = file.read_text(errors="replace")
            if file.suffix == ".json":
                try:
                    attachments.extend(text_attachments(json.loads(text)))
                except json.JSONDecodeError:
                    continue
            else:
                plain.append(f"\n--- {file.name} ---\n{text}")
    # Do not follow attachment paths in JSON: only explicitly supplied files
    # and inline text bodies are read, never screenshots or arbitrary paths.
    return "\n".join(plain + [runtime_excerpt(text, limit) for text in attachments])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--title", required=True)
    parser.add_argument("--tail", type=int, default=12000)
    parser.add_argument("paths", nargs="+")
    args = parser.parse_args()
    if args.tail < 256:
        parser.error("--tail must be at least 256 characters")
    message = collect_text(args.paths, args.tail)[-args.tail:]
    for offset in range(0, len(message), 3000):
        print(f"::error title={escape(args.title)} ({offset // 3000 + 1})::{escape(message[offset:offset + 3000])}")


if __name__ == "__main__":
    main()
