# TCMCraft

A browser home for Minecraft: Java Edition, forked from [r58Playz/ikvmcraft](https://github.com/r58Playz/ikvmcraft). A new launcher, local username-only profiles, optional Microsoft accounts, and an experimental legacy runtime path back to **Minecraft 1.0**.

![The redesigned TCMCraft launcher](assets/launcher.webp)

Minecraft runs through a [custom IKVM build](https://github.com/r58Playz/ikvm/tree/wasm) and a [custom .NET WebAssembly runtime](https://github.com/r58Playz/dotnet-runtime/tree/wasm-jit-11.0.0). The retained Mesa/wink path supplies OpenGL over WebGPU; a source-built experimental native WebGL2 compatibility path is being integrated alongside it (see the validation status below). Networking uses a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) server; `?wisp=<url>` selects one.

## What's changed

- Responsive charcoal/green launcher, searchable version library, Vanilla/Fabric selection, account dialog, files/mods explorer, and a new game/progress/error screen.
- **Offline profiles need only a player name.** No Microsoft account, cached login, or previous account verification is required. Names are 3–16 ASCII letters, numbers, or underscores.
- Microsoft sign-in remains a separate, optional mode. An offline profile never borrows a signed-in account's access token or UUID.
- Release catalogue and downloads extend to canonical `1.0` (`1.0.0` is accepted as an alias). Pre-1.6 named sound assets and the older LWJGL dependencies are installed too.
- Download integrity checks, retry/recovery, local installed-file verification, completion markers, and explicit Fabric installation errors.
- The launcher itself loads without the large .NET runtime. Benchmark jars are fetched only with `?bench`.

### Compatibility status — please read

| Versions | Status |
| --- | --- |
| 1.13–26.2, Vanilla / Fabric | Existing upstream runtime path. Upstream reports support with Fabric 0.19.x; gameplay has **not** been re-tested in this environment. |
| 1.6–1.12.2, Vanilla | New LWJGL2→3 compatibility assembly and download path. **Experimental; gameplay unverified.** |
| 1.0–1.5.2, Vanilla | Also includes a headless legacy entry point and Java 25 applet compatibility transforms. **Experimental; gameplay unverified.** |

**Playable 1.0 is not yet established.** Selecting/downloading a version and passing launcher/bytecode tests are not proof that the game runs. The full .NET/IKVM build and legacy gameplay could not be tested here: the complete runtime toolchain/artifacts are unavailable and required GitHub release-asset downloads are blocked. A standalone native graphics test does not supply that game runtime. See [the legacy runtime notes and remaining validation](docs/legacy-runtime.md).

Fabric selection is available from 1.13 onward; older versions use Vanilla. Newer catalogue entries are not automatically gameplay-tested versions.

## Profiles and storage

Choose **Player profile → Offline profile**, enter a name, and select **Use offline profile**. The default is `Player`. The loader derives the standard Java `OfflinePlayer:<name>` UUID, so keep the same spelling/capitalization to retain that identity's inventory.

Offline profiles are unauthenticated identities for single-player and servers configured to accept offline players. They do not authenticate to Realms or servers requiring verified accounts. They do not grant a Microsoft account or bypass a server's authentication. First-time game/runtime downloads still need internet; this is not an offline-installable PWA.

Preferences persist in local storage. Game files, mods, saves, and resource packs live in this origin's OPFS browser storage. **Clearing site data deletes them.** Export backups through **Files & mods**. Versions currently share the `minecraft` game directory: never open a newer save in an older Minecraft version. Private browsing, another origin/port, or another browser can have separate storage.

## Frontend development

Requires **Node 24+** (`.nvmrc`) and pnpm. No Java/.NET build is necessary to work on the launcher:

```sh
cd frontend
pnpm install --frozen-lockfile
VITE_HTTP=1 pnpm dev --host 0.0.0.0
```

The dev server listens on port **5021**. `VITE_HTTP=1` is useful behind an HTTPS reverse proxy such as Arena's preview. Without it, development defaults to a local HTTPS certificate. Plain HTTP is suitable only for localhost or a secure reverse proxy, not remote browser gameplay.

The preview shows the launcher; **Play needs the built `_framework` and Java image**. If they are missing, it displays a build-runtime error instead of breaking the whole interface.

The runtime requires OPFS, `SharedArrayBuffer` and cross-origin isolation. Graphics selection is **Automatic**, **WebGPU (fast)**, or experimental native **WebGL2**. Automatic checks for a usable WebGPU adapter first, then WebGL2; the full Minecraft WebGL2 gate must pass before non-WebGPU gameplay is considered supported. Chromium is the primary target; the presence of `navigator.gpu` alone is not enough. Serve these headers (also supplied in `frontend/public/_headers`):

```text
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

**Play opens a screen-sized popup**, leaving the launcher open. Browser policy decides whether it is a separate window or a tab, and true fullscreen may need a click on the game's fullscreen control. If popups are blocked, allow them for this site and press Play again. Microsoft credentials are handed to the popup through one-use session storage, never a URL.

On GitHub Pages, the game window registers `coi-serviceworker.js` and reloads once to enable isolation without custom server headers. The worker only adds response headers; it does not cache game files or provide offline installation. Asset URLs and the runtime image work beneath a repository subpath such as `/tcmcraft/`.

The development Wisp proxy allows private/loopback destinations and **must not be exposed as an unrestricted public proxy**.

### Graphics startup failures

The launcher checks the selected backend and the game popup checks again **before** loading .NET/IKVM or downloading game files. Automatic prefers a usable `navigator.gpu.requestAdapter({ powerPreference: "high-performance" })` result, then tests WebGL2. Choosing **WebGL2 (experimental)** bypasses WebGPU entirely, including the adapter probe. Missing/rejected/timed-out adapters and unavailable/lost WebGL2 contexts have distinct errors; **Check graphics again** or **Try again** performs a fresh check.

A successful probe does not prove Minecraft renders. Native device/context/shader failures are reported even if Minecraft catches the exception and Java returns normally. The initialized runtime does not silently change backends after a native failure. Optional Vulkan warnings, loaded exception-class names and offline-profile HTTP 401s are not treated as that failure. Signing in, changing the heap or upgrading IKVM cannot supply a missing graphics API.

### Native WebGL2 integration and validation

The new `native/graphics/` build replaces the graphics seam used by GLFW/LWJGL with runtime-selected wink or native desktop-GL-to-WebGL2 dispatch. It uses pinned Krypton/NG-GL4ES, glslang and SPIRV-Cross, preserving Minecraft's Java renderer, IKVM and Fabric. It does not add TeaVM, JSPI, MobileGlues or a WasmGC runtime.

**This branch is not yet a verified playable fallback.** Actual GLFW main-thread/pthread tests have drawn/read fixed-function and desktop GLSL 3.30 pixels without WebGPU, but that is not Minecraft gameplay. The complete Pages build now includes a real Minecraft 26.2 startup/title-render test with WebGPU forbidden in both document and workers. It must pass; no launcher-only or standalone native result substitutes for it. The [native graphics notes](docs/webgl2-native.md) distinguish each test level, reproduction commands and remaining gameplay gates. No unrestricted OpenGL 4.6, Sodium or device-FPS claim is made.

## GitHub Pages deployment

The deployment workflow is [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml). It tests the launcher and popup, builds the **full** .NET/IKVM game distribution, builds/tests the actual GLFW/WebGL2 layer, runs the real Minecraft WebGL2 startup gate, checks that `_framework` and the Java image exist, and publishes an official Pages artifact. It refuses to publish a launcher-only or oversized distribution. It does not need Cloudflare credentials.

One-time repository setup:

1. Enable workflows in **Actions** if GitHub disabled them for the fork.
2. In **Settings → Pages → Build and deployment**, choose **GitHub Actions** as the source.
3. Merge the PR into `master`. Pushes to `master` deploy automatically. To retry, open **Actions → Deploy GitHub Pages → Run workflow**, select `master`, and run it. A Pages environment approval may be required if the repository has deployment protection rules.
4. Wait for **Build and test complete site** and **Publish site** to turn green. The deployment summary/environment contains the live URL. A successful frontend test or uploaded artifact alone is not a successful deployment.

The old **Build** manual workflow delegates to `deploy.yml`; it can be dispatched with a selected branch when introducing the new workflow in a PR. Branch dispatches build/test only; publication is restricted to `master`. A GitHub connection without Actions/Pages administration permissions cannot enable those settings on your behalf.

A successful deployment does not establish legacy gameplay compatibility; the validation matrix below remains necessary.

## Full runtime build

On Linux, install **.NET 11**, a **JDK 17+** with both `javac` and `java`, pnpm/Node 24+, CMake, Ninja/Make and, if needed, Mono. Network access is required to GitHub release assets, Maven, and the Minecraft/Prism asset hosts.

```sh
(cd loader && dotnet workload restore)
make build                         # prepares statics, IKVM bundles and _framework
make serve                         # development server (also rebuilds)
make publish                       # production output in frontend/dist/
```

`build-lwjgl-compat.py` fetches and SHA-256-verifies pinned **LWJGLX 0.29**, merges its legacy APIs with the patched WASM LWJGL3 jar, and invalidates the legacy DLL when inputs change. Its output and downloaded artifacts stay in ignored `statics/`; no Minecraft game jars are bundled in this repository. The modern and legacy `org.lwjgl` assemblies are selected mutually exclusively at launch.

Production hosting must serve the generated `_framework`, Java `image`, static assets and isolation headers, and provide/reach a suitable Wisp endpoint. A frontend-only Vite build is **not** a complete game distribution.

## Tests

```sh
cd frontend
pnpm test                          # profiles, versions, metadata, integrity, OPFS
pnpm build                         # TypeScript + production bundle; needed by Pages test
pnpm exec playwright install chromium
pnpm test:e2e                      # desktop/mobile, popup and static-host isolation
pnpm test:native-graphics          # actual GLFW/desktop GL, after native --tests build
pnpm test:runtime-webgl2           # real Minecraft 26.2, requires full make build
cd ..
python3 build-lwjgl-compat.py test  # JDK-only bridge bytecode regression checks
```

The lightweight `test:e2e` browser tests use deterministic metadata, mocked WebGPU adapter outcomes, and a stub at the .NET boundary; they do **not** run Minecraft or validate GPU rendering. `test:runtime-webgl2` is a separate slow real-client/runtime test, not a stub. Bridge tests verify preservation of WASM methods/native signatures, visibility, static initializers and isolation of conflicting helpers; they do **not** validate native WASM graphics/audio. The `Launcher tests` workflow runs these checks without game files or a Microsoft account.

## Upstream gameplay examples

These are upstream screenshots, not evidence that the new legacy path has been tested:

![Minecraft 26.2 with Fabulously Optimized](assets/26.2-fabulouslyoptimized.png)
![Minecraft 1.16.5 with 24 render distance](assets/1.16.5-24render.png)
![Minecraft 1.16.5 with BSL Medium shaders](assets/1.16.5-bsl.png)

## Attribution and license

LWJGLX uses the LWJGL BSD license. Self-hosted DM Sans and Space Grotesk use the SIL Open Font License. Their notices ship at [`frontend/public/third-party-notices.txt`](frontend/public/third-party-notices.txt) and are linked in About.

NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

```text
r58Playz/ikvmcraft - modded Minecraft in the browser with mono-wasm and IKVM
Copyright (C) 2026 Toshit Chawda

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published
by the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.
```
