STATICS_RELEASE=f0d239cc-b5b4-407d-b292-e405e1fa742f
IKVM_RELEASE=4884ec84-f2b5-4ef6-9e47-d48440ec3d40
HOST_ARCH:=$(shell uname -m)
ifneq ($(filter aarch64 arm64,$(HOST_ARCH)),)
HOST_SUFFIX?=-linux-arm64
else
HOST_SUFFIX?=
endif
DOTNETFLAGS=--nodereuse:false -v n
# false: mono compiles nothing ahead of time, and the JIT's code from `make images` is all there is. 30 MiB less to load (5 compressed), but 26.2 takes longer to its first frame: on an
# i7-1360P 8 s without a game image, where IKVM translates the game, and 1.7 s with one (5.8 on an N6000)
AOT?=true
OPT?=false
# the version of Minecraft, and of Fabric's loader for it, whose libraries are compiled ahead of time
MINECRAFT?=26.2:0.19.5
# 1: `make publish` also has the game images and saved game code there are (frontend/private): Mojang's code and mods', for a site of your own
GAME_IMAGES?=

statics:
	mkdir statics
	curl -fL https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/dotnet-jit$(HOST_SUFFIX).zip -o statics/dotnet.zip
	curl -fL https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/emsdk$(HOST_SUFFIX).zip -o statics/emsdk.zip
	curl -fL https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/libopenal.a -o statics/libopenal.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/ikvm-wasm-bundle$(HOST_SUFFIX).zip -o statics/ikvm.zip
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libSDL3-mt.a -o statics/SDL3.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libglfw3-sdl3-mt.a -o statics/libglfw3.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libwink-mt.a -o statics/libwink.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libwink_webgpu-mt.a -o statics/libwink_webgpu.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libwink_tint-mt.a -o statics/libwink_tint.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/wink-js-mt.zip -o statics/wink-js.zip
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/lwjgl3-mt.jar -o statics/lwjgl3.jar
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/liblwjgl3-mt.a -o statics/liblwjgl3.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/liblwjgl_stb-mt.a -o statics/liblwjgl_stb.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/liblwjgl_vma-mt.a -o statics/liblwjgl_vma.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libshaderc-mt.a -o statics/libshaderc.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libspirv-cross-mt.a -o statics/libspirv-cross.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libffi-mt.a -o statics/libffi.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/jna-mt.jar -o statics/jna.jar
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libjnidispatch-mt.a -o statics/libjnidispatch.a
	unzip -q -o statics/emsdk.zip -d statics/
	unzip -q -o statics/wink-js.zip -d statics/wink-js/

ikvmc-bundles: statics
	unzip -q -o statics/dotnet.zip -d statics/dotnet
	unzip -q -o statics/ikvm.zip -d statics/ikvm
	python3 build-ikvmc.py all

deps: statics ikvmc-bundles

build: ikvmc-bundles
	rm -r frontend/public/{_framework,ikvm} loader/bin/Release/net11.0/publish/wwwroot/_framework || true
#
	dotnet publish loader/IkvmWasm.csproj -c Release -p:IkvmWasmEnableAot=true -p:IkvmWasmManagedAot=$(AOT) -p:IkvmWasmEnableWasmOpt=$(OPT) $(DOTNETFLAGS)
	cp -r loader/bin/Release/net11.0/publish/wwwroot/_framework frontend/public/
	cp -r statics/ikvm/image frontend/public/
	# dotnet messed up
	sed -i 's/this.appendULeb(32768)/this.appendULeb(65535)/' frontend/public/_framework/dotnet.runtime.*.js
	python3 split-resources.py $(SPLITFLAGS)

# The libraries as class images, and the JIT's code of them, of IKVM and of .NET: images/, and frontend/public/images of what may be in a site.
# The app itself makes them, run in Node, so it is built before.
images: build
	python3 build-images.py --minecraft $(MINECRAFT)
	python3 build-code.py
ifeq ($(GAME_IMAGES),1)
	python3 build-code.py $(patsubst images/%.methods,%,$(wildcard images/*.methods))
endif

serve: images
	cd frontend && pnpm dev

# without the main module's function names, which a profile needs and a player does not
publish: SPLITFLAGS=--strip-names
publish: images
	cd frontend && pnpm build
ifeq ($(GAME_IMAGES),1)
	cp frontend/private/images/* frontend/dist/images/
endif

serve-publish: publish
	cd frontend && pnpm preview

dotnetclean:
	rm -rvf statics/dotnet loader/{bin,obj} loader/Generated.targets loader/ikvmc-manifest.g.json || true
ikvmclean:
	rm -rvf statics/ikvm {statics,jars}/ikvmc_*.{dll,pdb} {statics,jars}/*.aotprofile {statics,jars}/*.aotprofile.stamp loader/Generated.targets loader/ikvmc-manifest.g.json || true
clean: dotnetclean ikvmclean
	rm -rvf statics || true

.PHONY: ikvmc-bundles deps build images serve publish serve-publish dotnetclean ikvmclean clean
