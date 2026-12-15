# Pico engine bytes (owner build, committed here)

This folder is the **single resolution point** for the Pico / Pico 2 (RP2040 /
RP2350) board engine. `vite.config.js` aliases the npm-shaped specifiers
(`pico-emu/picoemu.wasm.js`, `pico-emu/picoemu.wasm.wasm`) onto this folder, so:

| consumer | resolves to | bytes |
|---|---|---|
| `vite dev` (http://localhost:5173 / lane ports) | `src/engines/pico-emu/*` | this folder |
| `npm run build` → `dist/assets/picoemu.wasm-*.wasm` (bundled primary) | `src/engines/pico-emu/*` | this folder |
| runtime fallback `/vendor/board-engines/pico-emu/picoemu.wasm.js` | `public/vendor/board-engines/pico-emu/picoemu.wasm.js` | mirror of this folder |

The runtime fallback is the **same byte set** — keep both copies in sync
(see refresh recipe below). It exists so a bundler-resolution failure still
boots an engine instead of an idle board.

## Why these bytes are committed (2026-10-20)

The container build (Dockerfile → `.github/workflows/deploy.yml`) checks out
**only this repo + openhw-studio-emulator**. The owner's checkout
(`/home/danish1075/Documents/rp2350/Pico-emu/web`) does not exist there, and a
vite alias to a missing path is a **hard build failure** ("Could not load …").
The same alias also embedded an absolute owner path in the built wasm asset,
so the deployed Pico would have 404'd on its engine.

For the engine owner's live build during engine work, opt out explicitly:

```sh
OPENHW_ENGINE_FROM=owner npm run dev   # aliases back to the owner's folder
```

Never in CI — CI must build from the committed snapshot.

## Provenance (measured 2026-12-13)

Copied **verbatim** from the engine owner's checkout
`/home/danish1075/Documents/rp2350/Pico-emu/web/` (same files, same md5/sha256;
build of 2026-12-13 — adds chip variants via `_picoemu_set_chip`
(0=rp2040, 1=rp2350a, 2=rp2350b, 3=rp2354a, 4=rp2354b), CYW43 chip-GPIO LED
state via `_picoemu_cyw43_gpio_out()`, SPI mirror provenance via
`_picoemu_spimirror_set_byte_reverse(on)` (engine-side reversal at the mirror
boundary, cleared on every firmware load), PSRAM via
`_picoemu_psram_set_size(mb)`, secure boot via
`_picoemu_set_secure_boot(enabled, otp_hex|null)`):

| file | md5 | sha256 | role |
|---|---|---|---|
| `picoemu.wasm.js` | `ff25d74672db241155c5de493b0344d3` | `dcffb776f77f8292447b2b2b64f9a6fb2bbf12fcaa92c72960814bb6cefbe09d` | emscripten glue (imports the wasm) |
| `picoemu.wasm.wasm` | `462c7d992d26c31027c2d2e1b8a6222a` | `ae3271a3ab1dbc9ef3a5bc0d338edad3a5b7e1b0bed852c999001e2be4951bb4` | engine wasm (796817 B, CPU + peripherals) |

Previous refresh 2026-11-28 (`b83786f` + the RP2350 SIO GPIO map fix): RV32
`gpio_put(HIGH)` / `OE_SET` land on the engine's RP2040 slots, so the Hazard3
core can drive pins. All repo mirrors (`src/engines/pico-emu/`,
`public/vendor/board-engines/pico-emu/`, `public/wasm/picoemu.wasm.wasm`) are
byte-identical to this pair (verified 2026-12-14 with `cmp` + sha256sum). Threads pair `picoemu.wasm.threads.js/.wasm` in `public/vendor/board-engines/pico-emu/` + `public/wasm/`: js md5 `ed0b44e0150e4b30462a33a564632c70` sha256 `dabd42fa40d88399d6cf41a75460447104d5f5477a9d3cb3a8100379555fb61a`, wasm md5 `52050b1b2506288c83c4a4ca6dab838f` sha256 `44fffa6690e017c2351a7fbbb8bb7fc22ba20b4ed681a1718f94f0816640bea8`.
The 2026-12-14 refresh adds the GDB monitor harness (vtime/run-for/
power-cycle/flash-cut), bootrom re-entry stage, expect-bkpt/capstone
(interpreter), and secure-element SDDs (ATECC608 personalization +
encrypted writes, STSAFE-A120 framing/session, TPM 2.0 objects) —
the WASM build carries the harness/secure-element code; the DWARF
source pane and `--tui` remain native-only stubs in the browser.

The same two files were already committed in this repo under
`public/vendor/board-engines/pico-emu/picoemu.wasm.js` (glue, md5 equal) and
`public/wasm/picoemu.wasm.wasm` (wasm, md5 equal) — the copies here move them
next to each other so the pair is importable from source.

**Glue + wasm must come from ONE build.** The glue resolves its wasm relative
to itself (`new URL('picoemu.wasm.wasm', import.meta.url)`); the runner
overrides that with `locateFile` + an explicit `wasmBinary` (the `?url` asset
above). A mismatched pair misbinds exports (e.g. `malloc → undefined`, then an
OOB trap) — proven 2026-10-14 by the glue×wasm pairing matrix. Never mix the
folder glue with an npm wasm or vice versa.

`picoemu.wasm.threads.js` / `picoemu.wasm.threads.wasm` (the pthreads build)
are not imported by the runner; they stay in `public/wasm/` + `public/vendor/` (refreshed 2026-12-14 from `build_wasm_threads.sh`, whose source list now mirrors `build_wasm.sh`).

## Engine-byte integrity (READ ONLY check)

```sh
npm run check:engine-bytes
```

It compares the bytes committed here against the owner folder **as it is
right now** and prints `engine | pinned file (md5) | owner file (md5 |
MISSING) | verdict`. Verdicts: `SAME` / `DIFFERENT` (the owner rebuilt —
information, not a failure) / `MISMATCHED PAIR` (a glue+wasm pair changed
inconsistently — the dangerous one) / `NOT BUILT` (the owner has no build
output) / `MISSING` (the **repo** side is broken → non-zero exit).

Rules: **read only** (it never copies anything), refresh **only from a
stable owner build**, **always take glue + wasm from ONE build**, run the
check **before and after** a refresh, and **re-run this engine's cells**
after refreshing. Full write-up: `docs/engine-bytes.md`.

`--repo-only` checks the repo side alone (that is what CI wants —
on CI the owner folders do not exist and the check reports
*owner folder not present (CI)* and still exits 0). `--json` gives
the machine-readable form.

## Refresh recipe (when the owner lands a new engine build)

```sh
OWNER="/home/danish1075/Documents/rp2350/Pico-emu/web"
DEST="src/engines/pico-emu"
MIRROR="public/vendor/board-engines/pico-emu"
cp "$OWNER/picoemu.wasm.js"   "$DEST/picoemu.wasm.js"
cp "$OWNER/picoemu.wasm.wasm"  "$DEST/picoemu.wasm.wasm"
cp "$OWNER/picoemu.wasm.js"   "$MIRROR/picoemu.wasm.js"     # runtime fallback
cp "$OWNER/picoemu.wasm.wasm" "$MIRROR/picoemu.wasm.wasm"
cp "$OWNER/picoemu.wasm.wasm" "public/wasm/picoemu.wasm.wasm"
sha256sum "$OWNER/picoemu.wasm.js" "$OWNER/picoemu.wasm.wasm" "$DEST"/* "$MIRROR/picoemu.wasm.js" "$MIRROR/picoemu.wasm.wasm" public/wasm/picoemu.wasm.wasm
```

Keep the glue and the wasm from the SAME build (same mtime/build window).
After refreshing, re-run the Pico cells (`pico-usb`, `pico2-pio-dma`,
`pico-wifi-gateway`, `pico-eth-gateway`) before committing.
