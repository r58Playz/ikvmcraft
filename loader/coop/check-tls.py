#!/usr/bin/env python3
"""check-tls.py <dotnet.native.wasm, or its parts in order>

A coop build has one wasm instance for all threads, so a thread switch re-points every global through which wasm-ld reaches a
thread variable of another file (GOT.data.internal.<name>). Which variables have one is the linker's doing. This fails when the
program has one that nothing re-points: that variable would silently be shared by all threads."""
import sys

RUNTIME = {  # dotnet-runtime src/mono/mono/utils/mono-wasm-coop.c tls_globals_load
    "__wasm_lpad_context", "__tls_locale", "__sig_pending", "mono_wasm_fence_word", "mono_wasm_jit_ci_only",
    "wasm_last_origin_section_len",
}
APP = {"_mesa_glapi_tls_Dispatch", "_mesa_glapi_tls_Context"}  # wink.c mono_wasm_coop_app_tls


def leb(b, p):
    r = s = 0
    while True:
        x = b[p]
        p += 1
        r |= (x & 127) << s
        s += 7
        if x < 128:
            return r, p


def global_names(b):
    p = 8
    while p < len(b):
        kind = b[p]
        size, p = leb(b, p + 1)
        end = p + size
        if kind == 0:
            n, q = leb(b, p)
            if b[q:q + n] == b"name":
                q += n
                while q < end:
                    sub = b[q]
                    size, q = leb(b, q + 1)
                    stop = q + size
                    if sub == 7:
                        count, q = leb(b, q)
                        for _ in range(count):
                            _, q = leb(b, q)
                            n, q = leb(b, q)
                            yield b[q:q + n].decode()
                            q += n
                    q = stop
        p = end


module = b"".join(open(f, "rb").read() for f in sys.argv[1:])
names = list(global_names(module))
if not names:
    sys.exit("check-tls: the module has no global names (stripped?): run this before the names are taken out")
prefix = "GOT.data.internal."
found = {n[len(prefix):] for n in names if n.startswith(prefix)}
missing = found - RUNTIME - APP
print("check-tls: " + " ".join(sorted(found)))
if missing:
    sys.exit("check-tls: nothing re-points " + ", ".join(sorted(missing)) + " at a thread switch: add them to loader/coop/wink.c")
