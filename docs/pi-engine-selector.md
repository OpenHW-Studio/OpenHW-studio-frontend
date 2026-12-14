# Pi 3 / 4 / 5 right-click Engine selector (2026-11-29)

## What the user sees

Right-click `openhw-pi3`, `openhw-rp4a` (or the `openhw-pi4` alias) or
`openhw-pi5` on the simulator canvas. The menu contains an **Engine**
submenu with two radio options:

- **Pyodide** — default, active. The deterministic CPython/JS peripheral
  model that these boards have always used.
- **unkernel** — badged `NOT WIRED`, with the note
  *"experimental · not wired — no browser SDK bundle / host bridge here;
  Pyodide still runs"*. Selecting it is allowed so the choice can be
  compared and saved, but it does not boot a Linux guest.

Selecting either writes `attrs.engine = 'pyodide' | 'unkernel'` on the board
component. The value is part of the circuit (`diagram.json`) and survives
save/load like any other component attr.

`openhw-rp4b` deliberately has **no** Engine submenu. It is a different board
identity: its fixed engine is `sbc-emu` (real AArch64 Debian snapshot), already
a Linux mode. Pi 3 and Pi 5 have no sbc-emu machine in this integration.

## What is actually wired

`src/worker/boards-registry.ts:resolveBoardEngineRequest()` is the single
resolution point:

| Family | requested | `engine` (runs) | `wired` |
|---|---|---|---|
| pi3 / rp4a / pi5 | `pyodide` (default or explicit) | `pyodide` | true |
| pi3 / rp4a / pi5 | `unkernel` | `pyodide` | false |
| rp4b | `sbc-emu` (fixed) | `sbc-emu` | true |

`src/worker/execute.ts` calls that resolver before instantiating
`RpiPyodideRunner`. It never imports or starts unkernel. An unkernel request
emits a worker `console.warn` with the exact reason; the UI shows the same
reason on a persistent banner (`data-testid="unkernel-engine-banner"`).

## Why unkernel is NOT wired (approach B)

The owner's spike (`/home/danish1075/Documents/simulator/sperte/unkernel`,
commit `d633e65`) is a **Node** proof: Debian aarch64 boots in WASM and
unmodified `gpiod`/`smbus`/`spidev` programs drive host component models
through synchronous wasm imports (`wasm_driver_gpio_set`, `..._i2c_xfer`,
`..._spi_xfer`, `..._pwm_set`, `..._adc_read`) and the `GpioHost`/`I2cHost`/
`SpiHost`/`PwmHost`/`AdcHost` boot options. Its README also records real
limits (no DT/VC4/RPi OS, gpiozero 1.6.2 `BadPinFactory`, fixed-level 1-Wire
reply, no IRQ/edge timing).

To make that runnable in this app we would still need, at minimum:

1. a browser-ready built `unkernel.wasm` + JS SDK bundle (~10 MB kernel plus
   Debian image) published as an npm package with the same export shapes;
2. a JSPI-capable worker path (this app's workers do not use JSPI);
3. a new `unkernel-runner.ts` bridging the five host hooks to the existing
   component models, plus save/restore of the guest disk;
4. an e2e proving a host LED reacts to a guest `gpiod` write.

None of those exist in this frontend today, so claiming a working unkernel
engine would be false. The selector exists so the user can see and record the
choice; the app never presents the fallback as a Linux boot.

## Evidence

- `tests/e2e/component-context-menu.spec.js` — 4 passed: real right-clicks on
  LED, resistor, ESP32, Pi 3, rp4a, Pi 5, rp4b; menu items; viewport clamping
  at three edges; Properties and Duplicate actions; no page errors.
- `tests/e2e/pi-engine-selector.spec.js` — 4 passed: Engine submenu on all
  three Pi families, both values persisted in the circuit JSON, honest
  fallback (`requested='unkernel'`, `engine='pyodide'`, `wired=false`),
  banner, switch back, and rp4b unchanged; no page errors.
- Screenshots: `/tmp/opencode/context-menu/e2e-*.png`.

Run serially with
`TMPDIR=$PWD/.tmp-vitest TEMP=$PWD/.tmp-vitest TMP=$PWD/.tmp-vitest npx playwright test <spec> --workers=1`.
