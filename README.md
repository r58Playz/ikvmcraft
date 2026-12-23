# ikvmcraft

Modern Minecraft + drop-in mods loaded dynamically in the browser with mono-wasm and IKVM. Uses a [custom fork of IKVM](https://github.com/r58Playz/ikvm/tree/wasm) with exact OpenJDK classloading semantics and other wasm patches, as well as a [custom fork of mono](https://github.com/r58Playz/dotnet-runtime/tree/wasm-jit-11.0.0) with a full wasm JIT tier significantly improving performance over interp/jiterp.

![Minecraft 26.4 with BSL Ultra and Fabulously Optimized modpack](assets/26.4-fabulouslyoptimized.png)
Minecraft 26.4 with BSL Ultra and Fabulously Optimized modpack

![Minecraft 1.16.5 in-game with 24 render distance](assets/1.16.5-24render.png)
Minecraft 1.16.5 in-game with 24 render distance

![Minecraft 1.16.5 in-game with BSL Medium & 12 render distance](assets/1.16.5-bsl.png)
Minecraft 1.16.5 in-game with BSL Medium & 12 render distance

Supports Minecraft 1.14-26.4 (and hopefully newer snapshots) with Fabric Loader 0.14.0-0.20.1 (older loaders lack the Knot hook point; Quilt is not supported). Java runtime is mostly Java 25 compliant. Uses OpenGL 4.6 on top of WebGPU. Java's networking is tunneled via emscripten through a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) server (`?wisp=<url>` picks one).

NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.

## building

1. download dotnet 11, a jdk, and potentially also mono. be on linux (x64 or arm64)
2. run `dotnet workload restore` in `loader` folder (with `sudo` if dotnet is a system-wide install)
3. run `make build` in this folder to build
4. run `make serve` to serve a DEVELOPMENT version that SHOULD NOT BE HOSTED PUBLICLY.
5. run `make publish` to build a PRODUCTION version in `frontend/dist` folder.

### without cross-origin isolation

`make build COOP=true` (or `publish`) makes a build whose threads are coroutines on the browser's main thread (JSPI) instead of workers over a SharedArrayBuffer, so the page needs no COOP/COEP headers. It needs `statics/dotnet-coop`, which is dotnet-runtime's branch `wasm-jit-coop-11.0.0` built with `WasmCoopThreads=true`; no release has it yet. The browser needs JSPI; only Chrome has been tried.

In this build the integrated server runs in a process of its own: when a world opens, the runtime forks into a worker that has a copy of the memory. The client keeps the server object it had at that moment, which no longer ticks, for the mods that look into it (minimaps read the world's name, folder and dimensions there). `?wj.IKVM_SERVER_SPLIT=0` keeps the server in the page. See `loader/coop`.

`make file COOP=true` packs that build into `frontend/dist-file`: open its `index.html` from disk, no server needed. `SINGLE=true` puts everything into the one HTML file. Saves are kept in IndexedDB, since a `file://` page has no OPFS, and only one tab at a time can have them open.

## License
```
r58Playz/ikvmcraft - modded Minecraft in the browser with mono-wasm and IKVM
Copyright (C) 2026 Toshit Chawda

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published
by the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program.  If not, see <https://www.gnu.org/licenses/>.
```
