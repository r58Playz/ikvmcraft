# Experimental native WebGL2 work

## Status: isolated native proof, not a Minecraft fallback

The app still uses **IKVM + the existing .NET WASM runtime + Fabric + Mesa/wink
on WebGPU**. None of those dependencies or launcher gates have been replaced.
No TeaVM, new JSPI integration, MobileGlues backend, or WasmGC migration is part
of this patch. No WebGL choice appears in the launcher.

`native/webgl2/` is the first independently buildable, native graphics proof:

```text
native desktop OpenGL calls / desktop GLSL 1.20
                    ↓
         pinned gl4es compatibility code
                    ↓
  tcm_webgl2_host_proc → Emscripten GLES bindings
                    ↓
         real WebGL 2 / OffscreenCanvas
```

This is **not** just `canvas.getContext('webgl2')` or a changed OpenGL version
string. It compiles C to WASM, loads desktop-GL function pointers from gl4es,
executes both an immediate-mode/matrix-stack draw and a programmable draw,
converts desktop GLSL 1.20, uploads a VBO, and verifies inside/outside pixels
using native `glReadPixels`. GL errors, compile/link failures, unexpected
pixels, missing contexts, and teardown failures cause a nonzero native exit.
Emscripten's `LEGACY_GL_EMULATION` is **not** enabled; gl4es does the desktop-GL
compatibility work.

The proof runs twice: on the browser thread, and in a pthread that owns its
OffscreenCanvas. Main-thread context proxying and WebGL 1 fallback are disabled.
It tests with WebGPU absent/forbidden in the document, forbids WebGPU access in
each pthread, and audits the linked JavaScript for WebGPU/wink references.
Negative tests block WebGL 2 and suppress rasterization: neither may pass just
because a context or procedure table exists.

### What it does NOT establish

- **Minecraft 26.2 is not fixed by this proof.** Desktop GLSL 1.20 and legacy
  fixed-function rendering do not establish the modern renderer's requirements.
- gl4es is a legacy OpenGL compatibility implementation, **not an OpenGL 4.6
  implementation**. WebGL 2 does not provide the whole GLES 3.2/desktop GL 4.6
  API. A version string or a non-null procedure pointer is not conformance.
- There is no new GLFW/LWJGL/IKVM-linked game artifact yet. The test owns one
  render context in one render thread; it does not establish context migration,
  resource sharing, or Minecraft's worker/native-call behavior.
- No Minecraft version, Fabric mod, Sodium build, touch input, audio, save/load,
  Huawei GPU, or device browser has been validated by these tests.
- The browser tests use **real software WebGL rasterization (SwiftShader)**,
  not a mock graphics context. They are not a hardware benchmark or an FPS
  prediction. In particular, there is no evidence for a 25–40 FPS claim.

## Reproduce

Install Node 24+, pnpm 12.26.0, Python 3.9+, CMake, Make or Ninja, and Emscripten
6.0.x. The CI workflow uses the same checksum-verified Emscripten **6.0.3** SDK
release as the existing runtime. The initial local proof used Emscripten
**6.0.9**, with a separate local compiler/cache; that does not upgrade the app's
runtime SDK. `build-info.json` records the actual compiler identity.

```sh
# Activate the Emscripten environment first, e.g. source /path/to/emsdk_env.sh
# If using a frozen SDK, allow its test-local cache to build WebGL variants:
export EM_FROZEN_CACHE=
python3 native/webgl2/build.py --jobs 2

cd frontend
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium
pnpm test:native-webgl2
```

`EMCC` and `CMAKE` can select executable paths. The build downloads a
SHA-256-verified source archive and writes everything into ignored
`.cache/native-webgl2/`. The output is **not** copied into the frontend or Pages
artifact. `frontend/native-test-results/` contains test evidence and failure
traces; it is ignored too.

For manual inspection, run
`python3 native/webgl2/serve.py` after building, then open its port 5032.
`?variant=worker` selects the pthread proof. The test server binds to `0.0.0.0`
and serves the required COOP/COEP headers. This page is a developer test, not a
playable launcher or a public proxy.

The separate **Native WebGL2 proof** workflow compiles from source and runs the
native browser tests. The launcher unit/mocked-browser suite remains separate;
a pass in one suite must not be presented as a pass in the other.

## Dependencies and why this is a separate gate

The compiled compatibility dependency is unmodified **ptitSeb/gl4es**, MIT:

- Revision: `8b1a3da5d2331d0f88b70be25963182d46eed857`
- Source: <https://github.com/ptitSeb/gl4es/tree/8b1a3da5d2331d0f88b70be25963182d46eed857>
- Archive SHA-256:
  `1c13cd4064497e12b566fcdb235cf96baacd0e2c2b8f55947e857b17f3b84ac4`
- Its license is copied to `wwwroot/licenses/gl4es-MIT.txt` alongside the test.
  Source and binaries are not vendored into Git or the shipping distribution.

NG-GL4ES/Krypton was investigated as a more modern candidate but is **not** a
linked dependency. Its native-GLES claims do not prove browser compatibility;
its historical combined build also pulled in unrelated backends. No historical
Krypton/MobileGlues patch, shader-success bypass, fake feature shim, or shared
shader-toolchain archive was imported into this proof.

Mesa/wink is OpenGL-over-**WebGPU**, not ANGLE, and its WebGL-shaped context API
does not imply a WebGL renderer. Merely adding `MAX_WEBGL_VERSION=2` to the
existing wink link cannot convert it to WebGL. Here those flags configure a
separate, actual GLES-to-WebGL transport beneath a desktop-GL implementation.

## Gates before exposing a fallback

1. **Native draw/readback:** this isolated legacy desktop-GL proof, including the
   real pthread path, reproducible against the shipping SDK in CI.
2. **Modern graphics coverage:** decide on and validate a suitable compatibility
   implementation. Exercise the actual Minecraft shader versions, textures,
   FBOs, indexed/instanced draws, buffer updates, and capability queries. Missing
   functionality must fail honestly, not be advertised as OpenGL 4.6.
3. **Native integration:** rebuild the GLFW/native graphics layer with distinct
   wink and WebGL dispatch. Cover `gl_backend_*`, GLFW proc lookup, GLX/EGL proc
   lookup and the static native registry without GL symbol recursion/collisions.
   Match Mono pthread context ownership, resize, presentation, destruction,
   offscreen transfer, and failure cleanup. Keep the original WebGPU path intact.
4. **Full IKVM artifact and gameplay:** test startup/render/input/audio/save/load
   for the requested Minecraft versions (including 1.0 and 26.2), then compatible
   Fabric/mod versions. A successful standalone C test is not this validation.
5. **Launcher and publication:** only after a real runtime backs it, add a
   persisted experimental WebGL2 selection, backend-specific preflight and
   diagnostics, and prove that selected path never requests a WebGPU adapter.
   Re-run the original WebGPU path before publishing the complete app.

Optimization mods cannot supply a missing backend. WasmGC is a separate runtime
architecture question, not a rendering flag. Neither should be marked enabled
as a side effect of this work.
