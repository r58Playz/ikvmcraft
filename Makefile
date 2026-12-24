STATICS_RELEASE=f0d239cc-b5b4-407d-b292-e405e1fa742f
IKVM_RELEASE=4884ec84-f2b5-4ef6-9e47-d48440ec3d40
# AWT's fonts (SIL OFL 1.1)
FONTS_URL=https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz
HOST_ARCH:=$(shell uname -m)
ifneq ($(filter aarch64 arm64,$(HOST_ARCH)),)
HOST_SUFFIX?=-linux-arm64
else
HOST_SUFFIX?=
endif
DOTNETFLAGS=--nodereuse:false -v n
AOT?=true
OPT?=false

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
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/liblwjgl_spng-mt.a -o statics/liblwjgl_spng.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libshaderc-mt.a -o statics/libshaderc.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libspirv-cross-mt.a -o statics/libspirv-cross.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libffi-mt.a -o statics/libffi.a
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/jna-mt.jar -o statics/jna.jar
	curl -fL https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libjnidispatch-mt.a -o statics/libjnidispatch.a
	mkdir statics/fonts
	curl -fL $(FONTS_URL) | tar -xz -C statics/fonts --strip-components=1 --wildcards '*/Liberation*.ttf' '*/LICENSE'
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
	dotnet publish loader/IkvmWasm.csproj -c Release -p:IkvmWasmEnableAot=$(AOT) -p:IkvmWasmEnableWasmOpt=$(OPT) $(DOTNETFLAGS)
	cp -r loader/bin/Release/net11.0/publish/wwwroot/_framework frontend/public/
	cp -r statics/ikvm/image frontend/public/
	mkdir -p frontend/public/image/lib/fonts frontend/public/image/conf/fonts
	cp statics/fonts/* frontend/public/image/lib/fonts/
	cp loader/fonts/fontconfig.Linux.properties frontend/public/image/conf/fonts/
	# dotnet messed up
	sed -i 's/this.appendULeb(32768)/this.appendULeb(65535)/' frontend/public/_framework/dotnet.runtime.*.js
	python3 split-resources.py $(SPLITFLAGS)

serve: build
	cd frontend && pnpm dev

# without the main module's function names, which a profile needs and a player does not
publish: SPLITFLAGS=--strip-names
publish: build
	cd frontend && pnpm build

serve-publish: publish
	cd frontend && pnpm preview

dotnetclean:
	rm -rvf statics/dotnet loader/{bin,obj} loader/Generated.targets loader/ikvmc-manifest.g.json || true
ikvmclean:
	rm -rvf statics/ikvm {statics,jars}/ikvmc_*.{dll,pdb} {statics,jars}/*.aotprofile {statics,jars}/*.aotprofile.stamp loader/Generated.targets loader/ikvmc-manifest.g.json || true
clean: dotnetclean ikvmclean
	rm -rvf statics || true
