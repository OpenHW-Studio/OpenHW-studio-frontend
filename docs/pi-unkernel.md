# Pi Engine selector: unkernel is wired (2026-11-29)

`attrs.engine = 'unkernel'` on `openhw-pi3`, `openhw-rp4a` (or `openhw-pi4`)
and `openhw-pi5` now boots a **real Linux kernel and Debian 13.7 aarch64
userland in WebAssembly**. The previous approach-B fallback to Pyodide is
gone: `resolveBoardEngineRequest()` returns `{requested:'unkernel',
engine:'unkernel', wired:true}`, and `createRunnerForBoard()` instantiates
`UnkernelRunner`. Pyodide remains the unchanged default when the attr is
absent or `'pyodide'`; `openhw-rp4b` keeps its fixed sbc-emu engine.

## What actually runs

1. The worker imports the repo-pinned SDK web entry (`unkernel/web` export
   shape) from `/vendor/board-engines/unkernel/sdk/web.mjs` via
   `importEngine`. It checks JSPI and refuses to boot if unavailable — no
   silent fallback.
2. It boots the patched Linux bundle (base initramfs + two host-hook patches)
   with the Debian erofs image as the read-only root and a prepared,
   memory-only data disk. The disk carries CPython 3.13.5 and
   `python3-libgpiod` in the overlay upper, so no network or apt is needed at
   run time.
3. The editor's Python runs **verbatim in the guest**. A guest `gpiod` line
   write arrives at the SDK's synchronous `wasm_driver_gpio_set` import;
   the runner samples the line into the ordinary host component models.
4. Guest console output (including `/dev/console` writes from the script) is
   streamed to the simulator serial monitor. Host component telemetry is the
   proof, not a guest print.

The guest is a **generic aarch64 Linux profile in a Pi board slot**, not an
emulated BCM/RP1 SoC. Guest line N maps to board GPIO N on a synthetic
32-line gpiochip. There is no device tree, VC4, RPi OS numbering, IRQ edge
timing or electrical modelling. Only the GPIO host hook is currently bridged
to component models; I2C/SPI/PWM/ADC kernel chardevs work with default host
behaviour but are not yet host-model-bridged.

## Assets and provenance

See `src/engines/unkernel/README.md` (sizes, limits) and `PROVENANCE.md`
(SHA-256, build commands, Debian package preparation). Total committed bytes:
about 106 MB (10.1 MB kernel, 77.8 MB Debian image, 18.5 MB prepared disk,
~1.5 MB SDK). The distro image is read with HTTP Range requests, so a boot
fetches only the blocks it needs.

## Proof

```
TMPDIR=$PWD/.tmp-vitest TEMP=$PWD/.tmp-vitest TMP=$PWD/.tmp-vitest \
  npx playwright test tests/e2e/pi-unkernel.spec.js --workers=1
```

The three board cells assert the Debian boot banner, the guest Python
markers, and the wired LED at 3.3 V / illuminated while the guest holds line
17 high. Two more cells assert the unchanged Pyodide default and rp4b.

`docs/pi-engine-selector.md` and `tests/e2e/pi-engine-selector.spec.js`
describe the superseded approach B (selectable but not wired, with a banner).
Their owner needs to update those expectations; this document is the current
contract.
