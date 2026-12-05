STATICS_RELEASE=192bd21d-7689-46d3-a0d9-53ea3df5feaf
IKVM_RELEASE=c830250f-24ea-4ad5-a94b-54434fa94856
DOTNETFLAGS=--nodereuse:false -v n
AOT?=true
OPT?=false
GRAPHICS_TESTS?=
GRAPHICS_JOBS?=$(shell python3 -c 'import os; print(min(os.cpu_count() or 2, 4))')

.PHONY: deps ikvmc-bundles graphics-native build runtime publish serve serve-publish dotnetclean ikvmclean clean

statics:
	mkdir statics
	wget https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/dotnet-jit.zip -O statics/dotnet.zip
	wget https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/emsdk.zip -O statics/emsdk.zip
	wget https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/SDL3.a -O statics/SDL3.a
	wget https://github.com/r58Playz/FNA-WASM-Build/releases/download/$(STATICS_RELEASE)/libopenal.a -O statics/libopenal.a
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/ikvm-wasm-bundle.zip -O statics/ikvm.zip
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libwink-mt.a -O statics/libwink.a
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libwink_webgpu-mt.a -O statics/libwink_webgpu.a
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libwink_tint-mt.a -O statics/libwink_tint.a
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/wink-js-mt.zip -O statics/wink-js.zip
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/lwjgl3-mt.jar -O statics/lwjgl3.jar
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/liblwjgl3-mt.a -O statics/liblwjgl3.a
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/liblwjgl_stb-mt.a -O statics/liblwjgl_stb.a
	wget https://github.com/r58Playz/IKVM-WASM-Build/releases/download/$(IKVM_RELEASE)/libffi-mt.a -O statics/libffi.a
	unzip -q -o statics/emsdk.zip -d statics/
	unzip -q -o statics/wink-js.zip -d statics/wink-js/

ikvmc-bundles: statics
	unzip -q -o statics/dotnet.zip -d statics/dotnet
	unzip -q -o statics/ikvm.zip -d statics/ikvm
	python3 build-ikvmc.py all

graphics-native: statics
	bash -ec 'source statics/emsdk/emsdk_env.sh; export EM_FROZEN_CACHE=; export EMCC_CORES=$(GRAPHICS_JOBS); python3 native/graphics/build.py --jobs $(GRAPHICS_JOBS) $(GRAPHICS_TESTS)'

deps: statics ikvmc-bundles graphics-native

# Local builds prepare dependencies once. CI can call `runtime` after restoring
# exact prepared outputs, instead of unzipping/relinking the same inputs twice.
build: deps
	$(MAKE) runtime

runtime:
	@test -s loader/Generated.targets -a -s statics/graphics/build-info.json || { echo "Run make deps before make runtime" >&2; exit 1; }
	rm -rf frontend/public/_framework frontend/public/image frontend/public/graphics loader/bin/Release/net11.0/publish/wwwroot/_framework
	EM_FROZEN_CACHE= dotnet publish loader/IkvmWasm.csproj -c Release -p:IkvmWasmEnableAot=$(AOT) -p:IkvmWasmEnableWasmOpt=$(OPT) $(DOTNETFLAGS)
	cp -r loader/bin/Release/net11.0/publish/wwwroot/_framework frontend/public/
	mkdir -p frontend/public/graphics
	cp statics/graphics/build-info.json frontend/public/graphics/
	cp -r statics/graphics/licenses frontend/public/graphics/
	cp -r statics/ikvm/image frontend/public/
	# dotnet messed up
	sed -i 's/this.appendULeb(32768)/this.appendULeb(65535)/' frontend/public/_framework/dotnet.runtime.*.js
	python3 split-resources.py

serve: build
	cd frontend && pnpm dev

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
