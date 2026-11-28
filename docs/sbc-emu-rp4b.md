# rp4a vs rp4b — two Raspberry Pi 4 B modes

| identity | type | engine | what it is | entry point |
|---|---|---|---|---|
| **rp4a** | `openhw-rp4a` (alias `openhw-pi4`) | Pyodide 314.0.8 + JS peripheral models | CPython scripts, deterministic virtual-time device models, **no Linux/ARM** | `src/worker/runners/rpi-pyodide-runner.ts` |
| **rp4b** | `openhw-rp4b` | sbc-emu WASM | real AArch64 Linux guest (snapshot), four bridged host hooks, opt-in | `src/worker/runners/sbcemu-runner.ts` |

Pi 3 (`openhw-pi3`) and Pi 5 (`openhw-pi5`) remain Pyodide-only; no sbc-emu
Pi 3/Pi 5 integration is included. Existing saved circuits using
`openhw-pi4` keep resolving to the rp4a family (the alias is in the registry
match list, component catalog, pin map and board-language resolver).

## What rp4b actually bridges

sbc-emu's WASM ABI exposes host hooks only for its Pi board (`with_pi` in
`wasm/src/lib.rs`). The runner wires exactly four of them, and only when a
matching model is wired to the board (otherwise the per-tick pump is inert):

| host hook | component model | guest-facing device |
|---|---|---|
| `sbc_gpio_level(17)` | `openhw-led` on pin 17 | `/sys/class/gpio/gpio529` (chip base 512 + BCM 17), output |
| `sbc_gpio_input(27, …)` | `openhw-pushbutton` on pin 27 | `/sys/class/gpio/gpio539`, input |
| `sbc_set_sensor(kind, value)` | BME280/BMP180-style sensor | `/sys/bus/iio/devices/iio:device0` (bme280) temperature/pressure/humidity |
| `sbc_set_adc(ch, volts)` | potentiometer/analogue model on pin 0–7 | `/sys/bus/iio/devices/iio:device1` (mcp3008) `in_voltageN_raw` |

GPIO17 LED output is published through the base runner's `sampleGpioOut`
hook; GPIO27, sensors and ADC are pushed into the engine once per tick from
the host models. With no components attached the engine still boots and
streams UART, but no component discovery or sensor sampling happens.

## E2E evidence (`tests/e2e/sbcemu-rp4b.spec.js`, 2 passed / 0 skipped)

Run: `npx playwright test tests/e2e/sbcemu-rp4b.spec.js --workers=1`,
`TMPDIR=TEMP=TMP=$PWD/.tmp-vitest`. No-HMR static dev server used to keep
unrelated agents' edits from reloading the page mid-run.

- Catalog/registry cell asserts both `openhw-rp4a` **and** `openhw-rp4b` in
  `LOCAL_CATALOG`, distinct engines/runners, `openhw-pi4` → rp4a alias, and
  Pi 3/Pi 5 still on Pyodide.
- Boot cell: `RP4B_BOOT_MS=3941` to the guest's own `RP4B_BOOT_OK` on
  `/dev/ttyAMA0` (resumed snapshot, not a cold boot).
- GPIO cell: guest sets `gpio529` HIGH, reads back `RP4B_GPIO_HI=1`, host LED
  telemetry `illuminated=true`.
- Sensor/ADC cell: `RP4B_T0=25000… RP4B_A0=512` → host BME280 31 °C and pot
  wiper 80 % → `RP4B_T1=31000… RP4B_A1=205` from guest IIO reads.
- Button cell: host `press` → guest `gpio539` reads 1.
- `verdict.reasons=[]`, `ok=true`, `pass=true`.
- Regression: `rpi-boards.spec.js` + `board-file-extension.spec.js`
  **12 passed** with the rp4a alias.

## Performance — honest comparison

| metric | rp4b (sbc-emu) | rp4a (Pyodide Pi 4) |
|---|---|---|
| guest | real Linux 6.18 arm64 + device drivers | CPython shims over JS models |
| boot to first command | ~3.9 s from 15 MB snapshot | ~4–6 s to first script (no boot at all) |
| guest/wall ratio | `2.732` over a 2.5 s wall sample (guest clock paces wall; fast-forward while idle) | virtual time is fast-forwarded; ratio is a model parameter, **not** a real-time clock |
| insns/s | 665 MIPS burst during restore, ~1 MIPS at idle shell (`[SBCSTAT …]` from emulator counters) | **not comparable**: no instruction emulation |
| fidelity | real kernel, sysfs/IIO, UART | deterministic peripheral APIs only |

Upstream sbc-emu reports a Pi OS cold boot in the browser of 313 s interpreted
→ 160 s with its WASM JIT; the snapshot avoids that entirely. rp4b does **not**
replace rp4a: rp4a has far wider component coverage (I2C, SPI, PWM, UART,
1-Wire, DHT, NeoPixel, camera) and instant virtual-time scripts. rp4b proves
that real Linux can run here, with four hooks, at snapshot cost.

Limits: no SD-card image is bundled (`sbc_disk_read` returns zeros, guest
writes stay in the overlay); no guest filesystem persists between runs; only
Pi 4 Model B is supported; the 15 MB snapshot and 6.4 MB WASM are downloaded
from this repo, not from the network at runtime.

## Other sbc-emu boards — evaluated, not added

The same `wasm/src/lib.rs` implements `sbc_gpio_level` / `sbc_gpio_input` /
`sbc_set_sensor` / `sbc_set_adc` with `with_pi` only; no other board has host
hooks. All use BSD-3 (esp32sim-derived crates keep their MIT/Apache notices).

| board | verdict for "add next?" |
|---|---|
| Orange Pi 5 (RK3588S) | No — browser support but experimental, and no host hooks; would be UI-only. |
| Orange Pi One (H3) | No — experimental browser demo, no host hooks, no component story. |
| Orange Pi RV (JH7110) | No — experimental RISC-V, no host hooks; different ISA/toolchain. |
| Tinker Board S (RK3288) | No — experimental browser demo, no host hooks. |
| Jetson Nano (Tegra X1) | No — experimental, ~15 s boot, GPU-focused, no host hooks. |
| Jetson Orin Nano (Tegra234) | No — newest/experimental, no browser build in the public site, no host hooks. |
| ESP32-S31 | No — browser boot chain works but no host hooks; it is a different SoC family, not a Linux SBC fit. |

Recommendation: add none until sbc-emu generalises the four host hooks beyond
`Board::Pi`; rp4b is the only sbc-emu board that can currently drive host
component models.
