# FEATURES #17 — GNU ld.bfd for browser-compiled Xtensa sketches: feasibility + landed wiring

Date: 2026-12-15. Worktree `wt-fe-gnuld` branch `agent/gnu-ld-feas` on FE `md` ef4d4a6a.
No backend edits, no FEATURES edits. Scratch: `.tmp-vitest/` in the worktree.

## Root cause (reproduced)

Pinned ld.lld 22.1.4 lacks GNU ld's Xtensa link-time literal relaxation.
Harness: prior lane's Node-WASI probe (`wt-fe-compilefix/.tmp-vitest/ble-link-probe.mjs`,
copied to `.tmp-vitest/ble-link-probe.mjs`) linking the catalog Bluedroid sketch
objects (GCC-built, arduino-cli cache `AF37D8CA…`) with pinned clang.wasm lld +
real core pack + FE espBuild sections.ld patches:

- exact FE argv: `IRAM0 segment data does not fit`, `.iram0.text` overflow **2243 B**
- `+ --icf=all`: overflow **1443 B**

Native ground truth (arduino-cli GNU ld build of the same objects, and a native
host link with the pack's real IDF `sections.ld`): `.iram0.text` **113,947 B**
(arduino) / 113,703 B (pack-real harness) at `0x40080404`; lld would place
131,263 B at `0x40080804` (+17,316 B in-section, +17,284 B net per prior lane).

## Option (a): GNU ld.bfd built for wasm32-wasi — WORKS, landed as fallback

Built Espressif `binutils-gdb@fcba0381` (branch `esp-binutils-2_43`, binutils
2.43.1 — same version as crosstool-NG esp-14.2.0_20260121) with wasi-sdk 24
clang-18, `--host=wasm32-wasi --target=xtensa-esp32-elf`, ld-only
(`--disable-gdb/sim/gas/binutils/gprofng/nls/plugins`). Vanilla binutils has no
esp32 config either (`xtensa*-*-*` generic + dynconfig); the Espressif fork
carries the xtensa dynconfig machinery.

Required scratch patches (in `.tmp-vitest/toolchain/patches/`):

1. `libiberty/pex-unix.c` → ENOSYS stub (no subprocesses in WASI; ld/bfd never
   call pexecute). `libiberty/waitpid.c` → stub. `strsignal.c`: `psignal`
   signature const fix. `choose-temp.c`: mktemp/mkstemp absent in wasi-libc →
   pid+counter uniquifier.
2. `bfd/opncls.c`: no `umask` in wasi-libc → mask=0.
3. `opcodes/sysdep.h` + `xtensa-dis.c`: no SjLj setjmp → disasm bailout = abort.
4. `libctf/ctf-decls.h`: explicit `qsort_r` declaration. `libctf/ctf-open-bfd.c`:
   no `dup()` in wasi-libc preview1 → reopen by name under `__wasi__`.
5. `wasi-compat.c` (new): `dup` (ENOSYS), `dup2` (fd_renumber), `pipe/pipe2`
   (ENOSYS), `getpid`=1, real `tmpfile()` via uniquified O_EXCL+unlink.
6. `include/xtensa-config.h`: `XCHAL_HAVE_BE` 1→0 (see dynconfig caveat below).
7. zlib 1.3.1 built for wasm32-wasi (static) and linked.

Two link-time traps found and fixed:

- **wasm-opt post-link truncates main**: the wasi-sdk clang driver runs Binaryen
  `wasm-opt -O2` after linking; on this binary it inlines `__main_void` into
  `_start` and replaces the `__main_argc_argv` call with `unreachable`
  (deterministic trap after `args_get`, all hosts). Fix: link with `wasm-opt`
  absent from PATH. (Hello-world links are unaffected, which is why this only
  bites large mixed LTO/native links.)
- **libiberty `clock.o` shadows libc `clock()`** returning i32 vs i64 →
  signature-mismatch trap in `get_run_time`. Fix: remove `clock.o` from the
  scratch libiberty archive (libc provides clock).

Result: `ld.bfd.wasm` **1,954,385 B**, sha256
`0a11c540ef31d17f72e013b521f31bbc6822e45c39b3dbaece362546eedf8827`,
prints `GNU ld (GNU Binutils) 2.43.1`, exit 0 under Node WASI, FE custom host,
and wasmtime.

### BLE link proof (same objects/scripts/argv as lld baseline)

Under the FE custom WASI host (`src/compile/runtime/wasi.js`, in-memory VFS,
198 files), pack-real IDF `sections.ld`, libs wrapped in
`--start-group/--end-group` (GNU single-pass archive semantics — the plan's
empty group leaves `{{LIBS}}` outside any group, which GNU ld needs wrapped
or it fails `getenv` from libstdc++; lld rescans implicitly), `-L /lnk`:

- exit **0** in ~86–109 s, ELF **12,199,992 B**
- `.iram0.vectors` @0x40080000 size 0x404
- `.iram0.text` @0x40080404 size **0x1bbc7 (113,799 B)** — vs lld 131,263 B
  (**−17,464 B**), vs native pack-real harness 113,703 B (+96 B)
- `.flash.text` @0x400d0020 size 0xc4060 (native pack-real 0xc4044)
- IRAM0 end 0x4009bfcb < region end 0x400a0000 (16,437 B spare) ✓ fits

Key integration finding: the FE classic-overlay `sections.ld` uses absolute
`. = _iram_start + off` vector assignments (lld syntax) which GNU ld
misplaces (1 GB wrap). ld.bfd must link against the pack's **real IDF**
`sections.ld` (`lnk/sections.ld` in the core pack, byte-identical to
arduino15 esp32-libs 3.3.10), keeping only the `.init_array` SORT line.

### Dynconfig caveat (correctness follow-up, costed)

Native Espressif ld loads `lib/xtensa_esp32.so` dynconfig via dlopen per chip;
WASI has no dlopen, so the wasm build uses the static generic
`xtensa-config.h` with only `XCHAL_HAVE_BE` flipped to 0. Extracted
`xtensa_esp32.so` `xtensa_config_v1` differs from generic in 25/54 fields;
relaxation-relevant: `xchal_num_aregs` 64 vs 32, FP/booleans/mac16/mul32_high
present vs absent, caches/MMU (immaterial to ld). Output sizes matched native
to +96 B, suggesting transforms applied identically for this link, but a
shipping build should carry per-chip static dynconfig tables (esp32/esp32s2/
esp32s3 values extractable from the respective `.so` files by the same method:
`xtensa_config_v1/v2/v3` rodata symbols) selected by argv[0] in the
`xtensa_get_config_v*` fallback. Estimated: <1 day including rebuild+relink
proof. S3 wiring below therefore carries the same caveat (LX7 differs).

### Landed wiring (this branch)

- `src/compile/runtime/wasi.js`: add `fd_tell` (ld.bfd imports it; multicall
  does not) — `fd_seek(fd,0,1,ptr)`.
- `src/compile/runtime/toolchain.js`: `GNU_LD` pin (bytes/sha above) +
  `getGnuLdModule()` best-effort loader (base then fallback URL, size+sha256
  verified, failure → null, never throws).
- `src/compile/worker/compile-worker.js`: pass `getGnuLdModule` into the
  full-builder ctx.
- `src/compile/runtime/full-worker.js` `espBuild`: after the existing
  `--icf=all` IRAM0 retry, if still overflowing IRAM0 and the ld.bfd module
  is present, retry once with GNU ld.bfd: real pack `sections.ld` (+SORT
  line), group-wrapped libs, `-m elf32xtensa -L /lnk`, argv0 per chip
  (`xtensa-esp32-elf-ld.bfd` / `xtensa-esp32s3-elf-ld.bfd` /
  `xtensa-esp32s2-elf-ld.bfd`). Sketches that link under lld never reach
  this path (zero regression surface by construction).
- `public/toolchain/clang-v3/ld-bfd.wasm` (1,954,385 B; bundle delta
  +1.9 MB, well under the 50 MB sane bound). Mirror/CDN placement to match
  clang.wasm's pinned mirror is a main-lane follow-up; the loader already
  tries `TOOLCHAIN.base` first, then the local fallback where this file sits.

`npm run build` green; `dist/toolchain/clang-v3/ld-bfd.wasm` present.

### Browser proof

- Asset proof ✓ (Chromium via Playwright against vite on :5199): fetch
  `/toolchain/clang-v3/ld-bfd.wasm` → 200, 1,954,385 B, sha256 exact pin,
  `WebAssembly.compile` OK, exports `memory`+`_start`.
- `lib-ble` catalog cell: **blocked pre-link on this base** —
  `fatal error: 'BLEDevice.h' file not found` at the clang step
  (compileSource=failed). This is the documented pre-existing catalog
  header-mount blocker on md ef4d4a6a (see sweep header), unrelated to
  linking; the ld.bfd retry is never reached. Same failure mode for
  `lib-webserver` (`'WiFi.h' file not found`) in this environment.
  Costed follow-up: land the compilefix branch's ZIP-sibling library
  mounting (or mount the BLE/WiFi library packs in catalog flow), then
  `ESP32_SWEEP_ONLY=lib-ble` should pass compileSource=browser with the
  ld.bfd retry; runtime needle BLE_DONE would then also validate the
  relaxation output end-to-end. The link itself is proven under the exact
  FE host code (`src/compile/runtime/wasi.js`) in the harness above.

## Option (b): patch Espressif lld fork with relaxation — NOT recommended

`espressif/llvm-project` exists (branches `release/esp_2x.x`, `esp_main`), but
lld has no Xtensa relaxation pass at all; GNU's is in
`bfd/elf32-xtensa.c` (11,765 lines in the 2.43.1 fork, relaxation machinery
roughly half) built around BFD section/reloc models that do not map onto
lld's InputSection/synthetic-section architecture. Porting literal
elimination + windowed-call transforms + iterative section resizing is a
multi-thousand-line, multi-week effort, and shipping it requires rebuilding
the pinned 77 MB clang.wasm multicall (full LLVM wasm build, hours, >16 GB
RAM class) plus re-pinning. ld.bfd as a sidecar module (above) achieves the
same link result for +1.9 MB with no multicall rebuild.

## Option (c): pack-side `gcc -r` pre-relaxation — insufficient

Native `xtensa-esp32-elf-gcc -r` retest on worst IRAM members (lld-iram.json
top offenders): per-member recovery 908 B over top-10 members (2.6% of their
34,584 IRAM bytes; several members 0). Whole-archive `-r`:
libbtdm_app.a +602 B, libphy.a +995 B, libcoexist.a +93 B — and whole-archive
`-r` repacking destroys per-member archive GC granularity (everything pulled
always), which can net-negative. Even optimistic extrapolation (~1.5–1.7 KB)
does not reliably cover the 2,243 B overflow alone, and link-time decisions
(final addresses) are where most of the 17.3 KB comes from. Not a substitute.

## Regression

- lld baseline rerun after wiring: identical overflows **2243 / 1443 B**
  (lld argv path untouched by construction).
- Small classic sketch (no libs, arduino-cli cache 01A3CA98…, fqbn
  esp32:esp32:esp32) links under pinned lld: exit 0, ELF 12,881,944 B.
- `npm run build` green.
- Browser cells lib-ble/lib-webserver: blocked pre-link by the header-mount
  issue above (both fail at clang `'BLEDevice.h'`/`'WiFi.h'` not found,
  before any changed code path executes except the additive fd_tell).

## Measurements summary

| link | .iram0.text size | @ | IRAM0 result |
|---|---|---|---|
| lld exact FE argv | 131,263 (0x200bf) | 0x40080804 | overflow 2243 |
| lld + --icf=all | — | — | overflow 1443 |
| GNU native (arduino-cli) | 113,947 (0x1bd1b) | 0x40080404 | fits |
| GNU native pack-real harness | 113,703 (0x1bb27) | 0x40080404 | fits |
| **GNU ld.bfd.wasm (FE host)** | **113,799 (0x1bbc7)** | 0x40080404 | **fits, 16,437 spare** |

Artifact: `ld.bfd.wasm` 1,954,385 B sha256
`0a11c540ef31d17f72e013b521f31bbc6822e45c39b3dbaece362546eedf8827`
(md5 of the pre-dynconfig BE-flip build was `792db557…`; current LE build
md5 `e5b9990b9df80ee84d4260a21b91e4d6`).

## RAM / disk notes

Builds were RAM-gated (poll for avail ≥5120 MB before make phases; several
waits while other lanes ran). Browser cell attempts ran at avail
7361 MB (lib-ble) and 3892 MB (lib-webserver, gate missed as the window
closed — reported honestly; both failed pre-link for the header reason).
Disk: fetches/builds gated at ≥6G free (started 7.8G, wasi-sdk 375 MB +
binutils tree in scratch; scratch test wasms/dumps and the wasi-sdk tree
were cleaned before the browser run, patched sources preserved under
`.tmp-vitest/toolchain/patches/`). Final disk ~5.4G free (other lanes active).
