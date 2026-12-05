cmake_minimum_required(VERSION 3.22)
project(tcm_graphics LANGUAGES C CXX)

if(NOT EMSCRIPTEN)
    message(FATAL_ERROR "TCMCraft graphics must be built with emcmake/Emscripten")
endif()
if(NOT TCM_KRYPTON_SOURCE OR NOT EXISTS "${TCM_KRYPTON_SOURCE}/src/gl/glstate.c")
    message(FATAL_ERROR "Pass the checksum-verified Krypton source directory")
endif()
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_INTERPROCEDURAL_OPTIMIZATION OFF)
# Match the pinned .NET/wink runtime: legacy and standardized Wasm EH cannot
# coexist in a single browser module, even when the static link succeeds.
add_compile_options(-pthread -fwasm-exceptions -sWASM_LEGACY_EXCEPTIONS=0)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(ENABLE_RTTI ON CACHE BOOL "" FORCE)
set(ENABLE_HLSL OFF CACHE BOOL "" FORCE)
set(BUILD_EXTERNAL OFF CACHE BOOL "" FORCE)
set(ENABLE_GLSLANG_BINARIES OFF CACHE BOOL "" FORCE)
set(GLSLANG_TESTS OFF CACHE BOOL "" FORCE)
set(GLSLANG_ENABLE_INSTALL OFF CACHE BOOL "" FORCE)
set(ENABLE_OPT OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_C_API ON CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_GLSL ON CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_REFLECT OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_HLSL OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_MSL OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_CPP OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_CLI OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_STATIC ON CACHE BOOL "" FORCE)
set(SPIRV_CROSS_ENABLE_UTIL OFF CACHE BOOL "" FORCE)
set(SPIRV_CROSS_EXCEPTIONS_TO_ASSERTIONS ON CACHE BOOL "" FORCE)
add_subdirectory("${TCM_KRYPTON_SOURCE}/3rdparty/glslang" glslang EXCLUDE_FROM_ALL)
add_subdirectory("${TCM_KRYPTON_SOURCE}/3rdparty/SPIRV-Cross" spirv-cross EXCLUDE_FROM_ALL)

file(GLOB core CONFIGURE_DEPENDS "${TCM_KRYPTON_SOURCE}/src/gl/*.c")
list(REMOVE_ITEM core "${TCM_KRYPTON_SOURCE}/src/gl/gl_lookup.c")
file(GLOB wraps CONFIGURE_DEPENDS "${TCM_KRYPTON_SOURCE}/src/gl/wrap/*.c")
add_library(tcm_glcompat STATIC ${core} ${wraps}
    "${TCM_KRYPTON_SOURCE}/src/gl/getter.cpp"
    "${TCM_KRYPTON_SOURCE}/src/gl/glsl/glsl_for_es.cpp"
    "${TCM_KRYPTON_SOURCE}/src/gl/wrap/glesnative.cpp"
    "${TCM_KRYPTON_SOURCE}/src/gl/math/matheval.c"
    "${TCM_KRYPTON_SOURCE}/src/gl/vgpu/shaderconv.c"
    "${TCM_KRYPTON_SOURCE}/src/glx/hardext.c"
    "${TCM_KRYPTON_SOURCE}/src/glx/gbm.c"
    "${TCM_KRYPTON_SOURCE}/src/glx/streaming.c")
target_include_directories(tcm_glcompat PRIVATE "${TCM_KRYPTON_SOURCE}/include")
target_compile_definitions(tcm_glcompat PRIVATE STATICLIB NOX11 NOEGL NO_GBM DEFAULT_ES=3)
target_compile_options(tcm_glcompat PRIVATE -include "${CMAKE_BINARY_DIR}/namespaces.h")
target_link_libraries(tcm_glcompat PRIVATE glslang::glslang spirv-cross-c)
