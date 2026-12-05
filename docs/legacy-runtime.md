# Legacy runtime implementation and validation

## Status

The requested goal is **runnable Minecraft down to 1.0**, not just a longer picker. That acceptance criterion remains open until the full build and real browser gameplay pass. Legacy entries are explicitly marked experimental/unverified in the launcher.

The launcher/downloader work is independently tested. The new C# compatibility path has **not been compiled** against the custom IKVM/.NET 11 toolchain in this environment. No Minecraft version has been launched here.

## Implementation

- `frontend/src/versions.ts`: numeric releases from 1.0; 1.0.0 alias; legacy/Fabric era selection.
- `frontend/src/compatibility.ts` and `minecraft.ts`: Prism LWJGL requirements, pre-1.6 archived index, named asset copies into `assets/virtual/<index>` and `minecraft/resources`, integrity and local verification. Older complete ikvmcraft installs are verified locally before adding completion markers.
- `build-lwjgl-compat.py`: pinned/checksummed Fox2Code LWJGLX v0.29 acquisition, reproducible jar merge, input fingerprint and legacy DLL invalidation.
- `build-tools/MergeLwjglCompat.java`: retain the patched WASM implementations/native descriptors; add LWJGL2 APIs. Conflicting private/synthetic members and nested helpers are isolated instead of mixing unrelated LWJGL 3.3.6/3.4.2 implementations. Static-final writes remain in `<clinit>`. LWJGL2 API visibility is retained even where LWJGL3 made a method package-private.
- The merger corrects LWJGLX 0.29's duplicate OpenAL context creation/device-capabilities argument, and closes the legacy context/device before invoking the WASM implementation's cleanup.
- `build-ikvmc.py` and `loader/IkvmcManifest.cs`: mutually exclusive modern/legacy `org.lwjgl` assemblies. Modern releases continue to use the original patched jar.
- `loader/LegacyMinecraftLauncher.cs`: pre-1.6 constructor/session reflection, with null AWT canvas/applet and an OPFS game directory. Handles both Canvas-only and Component/Canvas constructors.
- `loader/Transforms/Compatibility`: replace the removed Java applet shell and implement the old abstract Minecraft crash hook without opening AWT. These transforms are registered only for the pre-1.6 entry point.
- `MinecraftLauncher.cs`: no modern resolution arguments on the pre-1.6 path; index-specific virtual asset directory; legacy `auth_session` formatting.

Mesa/Wink's pinned upstream describes OpenGL compatibility-profile support, and the existing WASM native build includes GL11 fixed-function entry points. This is encouraging, **not a native ABI/gameplay test**. Audio, callbacks, context creation, filesystem behavior and the Java 25 headless path still require testing together.

## Checks performed in this environment

- Frontend production TypeScript/Vite build.
- 46 unit tests: username-only profiles, validation, release/loader selection, legacy assets, metadata dependencies, Vanilla/Fabric install IDs, SHA-1 failure/retries, partial installations, migration, corruption recovery and network-free verification.
- Eight Chromium browser tests: persistence, optional Microsoft mode, 1.0 selection, loader switching, desktop/mobile layout, accessible dialogs/files, missing-runtime recovery and a cached launch with only the local name/zero token. Metadata and .NET are stubbed; browser security is not disabled.
- Java merger compilation using Eclipse's batch compiler from `@vscjava/java-language-server`, running on Java 21. Nine self-contained regression checks passed with JVM verification enabled.
- Additional **source-built, non-WASM** smoke: upstream LWJGL 3.4.2 plus pinned LWJGLX sources compiled against LWJGL 3.3.6, merged successfully, and 5,927 classes loaded/reflected with `-Xverify:all`. This is not the release-jar checksum test, IKVM compilation, or a test of the patched WASM natives.

## Environment blockers

- The checkout does not contain `statics/`, the custom .NET runtime, or `_framework`.
- GitHub source/API and package registries are reachable, but release downloads redirect to blocked `release-assets.githubusercontent.com` / `objects.githubusercontent.com` hosts. The official LWJGLX and patched LWJGL3 release jars could not be acquired.
- The available Java 21 runtime is a JRE, not a full JDK; Eclipse's compiler was used for local Java checks. CI explicitly provisions a JDK 17.
- Mojang/Prism requests through the development HTTP proxy fail TLS under the sandbox's outbound host restriction. Those explain the preview's catalogue HTTP 500s; the bundled catalogue remains usable.

Do not substitute source-built smoke-test jars for the pinned production artifacts or mark gameplay supported based on these checks.

## Remaining validation

1. On an unrestricted build host, run `dotnet workload restore` and `make publish`. Compile the new C# transforms and both IKVM bundles against the real, pinned WASM/native artifacts. Confirm the merger's LWJGLX SHA-256 check.
2. Serve the complete distribution with isolation headers and a working Wisp endpoint. Use normal Chromium security and WebGPU; do not disable web security to make tests pass.
3. Test at least the following in a disposable browser profile:

| Version | Path / check |
| --- | --- |
| 1.0 | Six-argument Component/Canvas constructor; concrete crash hook; old resources |
| 1.2.5 | Same legacy constructor family; old sound/music and saves |
| 1.5.2 | Five-argument Canvas constructor; applet type resolution; texture packs |
| 1.6.4 | Modern Main with LWJGL2; `${auth_session}` and virtual assets |
| 1.8.9 | LWJGL2 input/rendering; local profile UUID/inventory |
| 1.12.2 | Last LWJGL2 release; audio/libraries and save reload |
| 1.13 | First modern LWJGL3 boundary; ensure the legacy assembly is absent |
| 1.16.5, 26.2 | Existing Vanilla/Fabric regression checks |

For each: reach the title screen, create/load a world, render terrain, move/mine/place, capture/release pointer, resize/fullscreen, play sound, save/reload, and exercise a controlled launch failure. Confirm named assets and identity persist after reload.

4. Verify a custom username launches without Microsoft traffic and keeps the standard case-sensitive `OfflinePlayer:<name>` UUID. Test only an offline-mode server for unauthenticated multiplayer; verified servers/Realms should still reject that identity.
5. Separately regression-test optional Microsoft sign-in with the account owner's consent; never check credentials or access tokens into test fixtures.
6. Only after these pass, change the legacy UI/README compatibility claims from unverified to supported. Fix any native/API failures instead of treating successful downloads as support.
