# WASM Compiler Runtime — Source of Truth Notice

> **Do NOT edit the compiler runtime files in this directory directly.**

The canonical, upstream source of truth for OpenHW Studio's in-browser WASM compiler is:

- **`/home/danish1075/Pictures/wasm-compiler`** (cache: `/home/danish1075/Pictures/wasm-compiler-cache`)

## How to Make Changes

1. Make all compiler, toolchain, library-pack, `wasi.js`, `preprocess.js`, `toolchain.js`, and `full-worker.js` changes inside **`/home/danish1075/Pictures/wasm-compiler`**.
2. Rebuild / test inside `/home/danish1075/Pictures/wasm-compiler`.
3. Sync the built/updated runtime files into `OpenHW-studio-frontend/src/compile/runtime/` only after reviewing diffs for any OpenHW-Studio-specific integration hooks.

Editing files here directly causes drift between the main `wasm-compiler` repo and this frontend snapshot.
