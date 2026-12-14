# unkernel board engine — Linux profile for the Pi board slots

This is the committed mirror of the **unkernel** engine used when a Pi 3 /
Pi 4 (rp4a) / Pi 5 board component has `attrs.engine = 'unkernel'`. Unlike
the Pyodide default (a peripheral-level Python model), selecting unkernel
boots a **real Linux kernel and Debian 13.7 userland compiled to WebAssembly**
in the simulation worker.

The engine is **generic aarch64 Linux**, not an emulated BCM2837/BCM2711/
BCM2712/RP1 SoC. It occupies a Pi board slot because the Engine selector
lives there; guest GPIO line *N* is a synthetic `/dev/gpiochip0` line that
this runner maps to board GPIO *N*. There is no device tree, VC4/DRM, RP1,
RPi OS line numbering or real IRQ/edge timing. Board-specific Pyodide facts
(PWM pin policy, clock/temperature) do **not** apply to this engine.

## What is wired

- `src/worker/boards-registry.ts` resolves `requested='unkernel'` to
  `engine='unkernel'`, `wired=true` (Pyodide stays the unchanged default;
  rp4b keeps sbc-emu).
- `src/worker/execute.ts` instantiates `UnkernelRunner` for that request.
- `src/worker/runners/unkernel-runner.ts` loads the SDK web entry at runtime
  through `importEngine('unkernel/web', …)`, boots the patched kernel with
  the Debian distro and a prepared data disk, and bridges the guest's
  `wasm_driver_gpio_set`/`get` imports to the ordinary host component models
  (LED, relay, RGB LED, …). The editor's Python is executed verbatim by
  **guest CPython**, using Debian's `gpiod`, `smbus` and `spidev` modules;
  there are no JS shims or fallback to Pyodide.
- The five SDK host hooks exist: `gpio`, `i2c`, `spi`, `pwm`, `adc`. This
  runner currently bridges GPIO (output level + input injection); the other
  four are provided to the kernel so paravirtual chardevs work with sane
  defaults, and are documented as not yet host-model-bridged in `matrix.md`.

## Assets (repo-pinned, served from `public/`)

| File | Bytes | Purpose |
| --- | --- | --- |
| `public/wasm/unkernel/unkernel.wasm` | 10,137,096 | UP kernel bundle with base initramfs and the two GPIO/peripheral patches |
| `public/wasm/unkernel/debian.erofs` | 77,781,600 | Debian 13.7 aarch64 root image, read-only erofs labelled `kwroot` |
| `public/wasm/unkernel/debian-py.kwsparse.gz` | 18,486,421 | Data disk template: CPython 3.13.5 + `python3-libgpiod` 2.2.1 + `python3-smbus` + `python3-spidev` baked into the Debian overlay upper |
| `public/vendor/board-engines/unkernel/sdk/web.mjs` | 502,335 | SDK browser entry (`unkernel/web` export shape) |
| `public/vendor/board-engines/unkernel/sdk/_chunks/core.mjs` | 832,033 | Shared SDK core (kernel, disks, 9p, vsock, tty) |
| `public/vendor/board-engines/unkernel/sdk/_chunks/vk-host.mjs` + `vk-shader.mjs` | 410 + 43 | Lazy Vulkan helpers |
| `public/vendor/board-engines/unkernel/sdk/virgl.mjs` + `virgl.wasm` | 111,371 + 487,639 | Lazy GL renderer (unused by this runner) |

SHA-256 and the exact build commands are in `PROVENANCE.md`. The worker
fetches the three `public/wasm` assets at boot (the distro is read lazily
with HTTP Range requests); nothing is fetched from a CDN. The SDK is imported
from the committed mirror, never from node_modules in the deployed app.

## Honest limits

- ~106 MB of static assets; first boot downloads the kernel, data template
  and the distro blocks it actually reads (the erofs image is lazy).
- Requires JSPI (`WebAssembly.Suspending` / `promising`) in the worker. The
  SDK checks support and a failure is reported on the serial monitor —
  never masked as a Pyodide boot.
- Synthetic chardevs, not SoC peripherals: no DT, IRQ edges, clock
  stretching or electrical timing. `gpiozero` 1.6.2 in Debian trixie has no
  gpiod pin factory (`BadPinFactory`); use `gpiod` directly.
- A guest process releases its GPIO lines on exit, so a script that wants a
  component to stay driven must hold the line (e.g. `time.sleep()`) while
  host telemetry samples it.

## Proof

`tests/e2e/pi-unkernel.spec.js` (serial, one worker) asserts on all three Pi
board slots: real Debian console banner and SDK boot lines, guest Python
stdout through `/dev/console`, and the wired LED model at 3.3 V / illuminated
while the guest holds line 17 high. Pyodide-default and rp4b resolution cells
guard the untouched paths.
