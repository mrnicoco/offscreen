#!/bin/sh
# Compiles the engine to WebAssembly: wasm/dist/offscreen.js and offscreen.wasm. Needs Emscripten (em++) and nlohmann-json.
# JSON_INCLUDE is the folder that holds "nlohmann/json.hpp", if em++ does not find it by itself.
set -e
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p wasm/dist
export FLAGS="-std=c++20 -O3 -msimd128 -fwasm-exceptions -ffp-contract=off ${JSON_INCLUDE:+-I $JSON_INCLUDE} -I src"
ls src/*.cpp wasm/entry.cpp | grep -v main.cpp | WORK=$work xargs -P 4 -I {} sh -c 'em++ $FLAGS -c "{}" -o "$WORK/$(basename "{}").o"'
em++ $FLAGS "$work"/*.o -o wasm/dist/offscreen.js \
  -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=web,worker,node -sALLOW_MEMORY_GROWTH -sIMPORTED_MEMORY -sSTACK_SIZE=1MB -sFILESYSTEM=0 \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8
