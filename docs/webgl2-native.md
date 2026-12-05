# Native WebGL2 backend

## Status and acceptance

The current branch links a runtime-selected native graphics layer into the
**existing .NET + IKVM + LWJGL + Fabric** application. WebGPU/Mesa-wink remains
available; WebGL2 is a separate desktop-OpenGL compatibility implementation.
There is no new TeaVM, JSPI, MobileGlues or WasmGC integration.

**Actual Minecraft rendering without WebGPU is the acceptance test.** Neither
building the app, selecting a renderer, drawing native test triangles nor
publishing Pages proves this. The full-runtime browser gate described below
must pass before this work is considered a usable fallback. Minecraft 1.0,
Fabric rendering mods, input/audio, world creation/save/load and Huawei hardware
still need their own gameplay validation. No Sodium/GL 4.6/FPS guarantee follows
from the native tests.

## Runtime integration

```text
Minecraft's unchanged Java renderer (Vanilla or Fabric)
              ↓ IKVM / existing LWJGL native bindings
         rebuilt emscripten-glfw + GLX/EGL proc lookup
              ↓ TCM_GRAPHICS_BACKEND, fixed per runtime
        ┌──────────────────────┴────────────────────┐
        │ webgpu                                    │ webgl2
        Mesa/wink                                   Krypton / NG-GL4ES
        existing WebGPU transport                   glslang → SPIRV-Cross
        │                                           Emscripten GLES3 transport
        WebGPU                                      WebGL2
```

`native/graphics/backend.c` supplies the same GLFW backend functions as the
original seam and routes all procedure lookup to the selected backend. WebGL2
uses a single main-browser-thread-owned context and Emscripten's command proxy
from the managed render pthread. Presentation commits an offscreen framebuffer;
the document canvas is not transferred to the managed render worker. Unknown
backend names fail rather than accidentally falling into WebGPU.

`native/graphics/build.py` builds the actual seven archives and GLFW JavaScript
used by `loader/IkvmWasm.csproj`. Sources, patches and hashes are pinned. The
1048-entry desktop procedure table is generated from real archive exports.
Private symbol labels separate desktop GL wrappers and Mesa evaluator helpers
from Emscripten's raw GLES transport and wink, avoiding recursion and duplicate
symbols. Every new native object and link explicitly uses standardized Wasm
exception handling (`-fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=0`) to match
.NET/wink: a successfully linked mixture of legacy and standard EH still fails
browser validation. `compat.c` filters the
mobile driver's optimistic extension list; unsupported modern features are not
an OpenGL 4.6 compatibility promise. The 3.3/GLSL 3.30 interface is experimental,
not a conformance result.

The launcher persists `auto`, `webgpu` or `webgl2`; the game document rechecks the
chosen path before loading the runtime. `auto` prefers a usable WebGPU adapter,
then probes WebGL2. **Forced WebGL2 does not inspect `navigator.gpu` or request an
adapter.** A preflight probe is not a device/context allocation. A later native
failure is reported; the already-initialized runtime is not silently replaced
with another backend in the same document.

## Build and tests

Use the application's Emscripten SDK (the shipping release is 6.0.3), CMake,
Ninja/Make, Node 24+, pnpm 12.26.0 and Python 3.9+:

```sh
# Full .NET/IKVM/native application; requires .NET 11, JDK and Mono too.
(cd loader && dotnet workload restore)
make publish GRAPHICS_TESTS=--tests

pnpm --dir frontend test
pnpm --dir frontend test:e2e
pnpm --dir frontend test:native-graphics
pnpm --dir frontend test:runtime-webgl2
```

The Pages workflow requires the launcher, shipping native and real-client gates. A branch/PR build does not publish;
only a successful `master` build can deploy.

### CI build reuse and deployment speed

Launcher/legacy-bridge checks run in parallel with the runtime job through the
reusable `test.yml` workflow; they are no longer repeated by a second automatic
workflow. Full CI prepares dependencies once and calls `make runtime` for the
managed publish, rather than preparing/relinking dependencies again inside
`make publish`. Native compilation uses up to four available CPUs by default
(`GRAPHICS_JOBS` can override this).

Exact content-keyed caches retain (a) the compiled Java/.NET/native runtime and
(b) the real-wink native browser-test binaries. A warm UI-only change can skip
Mono/workload setup, dependency preparation and the complete native/AOT link,
while still building the new frontend. Loader, native, release-pin, compiler,
resource-loader or build-setting changes invalidate the appropriate output;
changed .NET SDK versions cannot reuse old managed runtime output. Generated
`obj/`, `bin/` and restored manifests are not source-key inputs. Prefix hits on
the dependency/download cache always discard derived native/managed bundles
before rebuilding. Cached runtime chunks, build identity, JDK image and license
files are checked for completeness before use.

**Caches reuse builds, not test results.** Both the real-wink native browser
suite and actual Minecraft-without-WebGPU gate run even on warm hits, and Pages
deployment still requires the launcher/bridge checks too. Compiled output may
be cached before the game gate finishes; that never permits deployment after a
failed game test. Cold builds and first runs on a new cache scope still pay the
full compile cost. Each workflow summary reports the two exact cache hits;
no fixed time reduction is promised without measuring a warm run.

### 1. Launcher tests

Unit tests exercise auto/forced choice, missing/rejected/late adapters, WebGL2
context failure/release and persisted handoff. Lightweight browser tests verify
that `TCM_GRAPHICS_BACKEND=webgl2` reaches the runtime builder even with a
throwing GPU getter. Their .NET boundary is stubbed: **not Minecraft tests**.

### 2. Actual GLFW/native integration

```sh
# If building this layer only, activate Emscripten first.
export EM_FROZEN_CACHE=
python3 native/graphics/build.py --jobs 2 --tests
pnpm --dir frontend test:native-graphics
```

The five cases link the shipping GLFW, native router, desktop driver and shader
compilers. Native C creates a GLFW window, obtains desktop GL procedures through
GLFW, draws fixed-function and desktop GLSL **3.30** triangles, reads four exact
pixels, swaps, destroys the window and checks context cleanup. Both browser
thread and `PROXY_TO_PTHREAD` paths are tested, with GPU access forbidden in the
document and pthread. A further core-profile pthread case checks that GLFW preserves the requested profile/forward-compatible flags and draws through desktop GLSL 3.30 without legacy APIs. Blocking WebGL2 or suppressing draws must fail.

A standalone local build without the runtime archives uses **aborting wink
stubs** to prove the WebGPU branch cannot be called. When the pinned `statics/`
archives exist, as in full CI, these tests link **real wink** and its five JS
libraries alongside WebGL2 instead. CI asserts that build identity; it cannot
silently pass on substitute wink functions. A strong-symbol intersection check
also rejects native collisions before the managed link. Neither native-only
variant establishes that WebGPU gameplay remains healthy. Tests
use real Chromium software WebGL rasterization, not mocked pixels, and do not
predict MatePad performance. Local native tests use Emscripten 6.0.9; the full
app's SDK is not upgraded by that local compiler. The test build records its
real-wink/stub boundary and exception ABI in `test-info.json`.

### 3. Real .NET/IKVM/Minecraft gate

`frontend/runtime-tests/minecraft.spec.ts` installs the actual Vanilla 26.2
client through the app's real OPFS installer and starts the built game runtime.
It does not replace .NET, Java, shaders, draws, Minecraft classes or game files.
It requires all of the following:

- WebGPU disabled in Chromium and throwing `navigator.gpu` getters in the actual
  document and .NET pthread bootstrap, with evidence those guards executed.
- Native backend output confirming WebGL2, more than 60 presented GLFW frames,
  and a read-only managed observation of Minecraft's actual `TitleScreen`, with its resource-loading overlay absent and subsequent title frames presented.
- A non-black, varied real game canvas, no forbidden GPU accesses or page errors,
  and attached screenshot/output for investigation.

A splash/loading screen alone cannot satisfy this gate. The read-only
`GetMinecraftScreen` export never changes Minecraft state. The gate validates
startup/title rendering, **not yet a playable saved world**. Set
`TCM_TEST_MINECRAFT_VERSION` to test another release; older obfuscated releases
need mapping-aware screen observation before they can satisfy this named-class
check. It is not appropriate to claim them tested from a 26.2 pass.

### 4. Original standalone proof

`native/webgl2/` and `pnpm test:native-webgl2` retain the earlier independent
legacy gl4es proof (GLSL 1.20 and pthread-owned OffscreenCanvas). It is separate
from the shipping Krypton backend and is not copied into the app. Its six
positive/negative tests are useful historical regression coverage, not the
full-runtime gate above.

## Source and license provenance

The .NET build explicitly clears the SDK-injected frozen-cache flag for its project-local Emscripten cache; clearing only the shell environment is insufficient. Missing optimized system libraries must be built, not replaced with undefined-symbol suppression.

The graphics build records exact identities in `graphics/build-info.json` and
ships dependency licenses under `graphics/licenses/`:

- Krypton/NG-GL4ES `6e153a1622a8d9ef903f7975aafbef2453571bab` (MIT).
- glslang `7099c123729e02f81d70559e79ee4360096fdfe5` (see upstream license).
- SPIRV-Cross `adec7acbf41a988713cdb85f93f26c8ca5ea863e` (Apache/MIT;
  includes its third-party notices).
- emscripten-glfw `v3.4.0.20250607` (Apache-2.0), retaining the runtime's existing
  event/input/thread patch while replacing only its graphics seam and rounding
  CSS positions to the native integer ABI. The WebGL2 seam also preserves desktop context-profile hints and refuses version requests above its experimental 3.3 interface.
- The existing Mesa-wink release remains linked for the WebGPU path.

Downloaded sources, archives, generated procedures, game files and browser
artifacts stay in ignored directories, not Git. No new shader-success bypass
or fake raster output is used. WasmGC is a separate unresolved runtime change,
not something enabled by Mono's GC safepoint flags.
