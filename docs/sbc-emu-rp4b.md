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
- Boot cell: `RP4B_BOOT_MS=4210` to the guest's own `RP4B_BOOT_OK` on
  `/dev/ttyAMA0` (resumed snapshot, not a cold boot).
- SD cell: guest mounts `/dev/mmcblk0` (pinned 32 MiB FAT image) and prints
  `RP4B_SD=RP4B_SD_OK` from `HELLO.TXT` (log line `RP4B_SD: RP4B_SD=RP4B_SD_OK`).
- GPIO cell: guest sets `gpio529` HIGH, reads back `RP4B_GPIO_HI=1`, host LED
  telemetry `illuminated=true`.
- Sensor/ADC cell: `RP4B_T0=25000… RP4B_A0=512` → host BME280 31 °C and pot
  wiper 80 % → `RP4B_T1=31000… RP4B_A1=205` from guest IIO reads.
- Button cell: host `press` → guest `gpio539` reads 1.
- `verdict.reasons=[]`, `ok=true`, `pass=true`.
- Regression: `rpi-boards.spec.js` + `board-file-extension.spec.js`
  **12 passed** with the rp4a alias.

## Speed optimisation (2026-11-29)

Measured twice each with this spec (`-g GPIO17`, warm no-HMR server):

| run | boot to guest needle | guest/wall | insns/s |
|---|---|---|---|
| before 1 / 2 | 4708 / 8006 ms | 2.635 / 2.584 | 662.67 / 659.93 MIPS |
| after 1 / 2 | 3643 / 4124 ms | 2.648 / 2.679 | 659.57 / 660.21 MIPS |

The boot path now fetches only WASM + snapshot; the 32 MiB SD image is read
lazily with a synchronous XHR on the first guest disk access (as upstream's
`web/worker.js` does). `sbc_now_ns()` is sampled only with the 2 s stats line,
and the tick interval moved 8→12 ms. Average boot fell from ~6.4 s to ~3.9 s;
guest/wall and insns/s are unchanged within noise. No snapshot shrink was
needed: the 15 MB image is already a resumed machine with only the IIO modules
and BusyBox loaded; trimming further would remove the drivers the green cells
need.

## Performance — honest comparison

| metric | rp4b (sbc-emu) | rp4a (Pyodide Pi 4) |
|---|---|---|
| guest | real Linux 6.18 arm64 + device drivers | CPython shims over JS models |
| boot to first command | ~4.2 s from 15 MB snapshot + 32 MB SD image | ~4–6 s to first script (no boot at all) |
| guest/wall ratio | `2.670` over a 2.5 s wall sample (guest clock paces wall; fast-forward while idle) | virtual time is fast-forwarded; ratio is a model parameter, **not** a real-time clock |
| insns/s | 660 MIPS burst during restore, ~1 MIPS at idle shell (`[SBCSTAT …]` from emulator counters) | **not comparable**: no instruction emulation |
| fidelity | real kernel, sysfs/IIO, UART | deterministic peripheral APIs only |

Upstream sbc-emu reports a Pi OS cold boot in the browser of 313 s interpreted
→ 160 s with its WASM JIT; the snapshot avoids that entirely. rp4b does **not**
replace rp4a: rp4a has far wider component coverage (I2C, SPI, PWM, UART,
1-Wire, DHT, NeoPixel, camera) and instant virtual-time scripts. rp4b proves
that real Linux can run here, with four hooks, at snapshot cost.

## Persistence — blocker, not a silent gap

A 32 MiB FAT SD image **is** bundled and byte-pinned; the guest can read it
and Linux in-memory writes go to sbc-emu's overlay. Guest state still does not
survive a worker restart. `wasm/src/lib.rs` at upstream `a881bf5` exports
`sbc_restore` but **no `sbc_save` and no overlay dumper**: `WebDisk.overlay()`
is private to the WASM module and no host callback receives guest writes
(`sbc_disk_read` is read-only). OPFS can store bytes the host owns, but the
host cannot obtain the machine image or disk overlay to put there. Adding
persistence therefore requires an upstream C-ABI export (e.g.
`sbc_overlay_take()` / `sbc_snapshot_take()`), which does not exist at the
current upstream HEAD (`a881bf5` is `origin/main`). No weakened cell claims
persistence.

## Why no Pi 3 / Pi 5 sbc-emu modes exist

- **Pi 3 B**: upstream `docs/decisions.md` states plainly that "the Pi 3B was
  never started"; there is no BCM2837 machine crate, no Pi 3 board entry in
  `sbc-emu boards list`, and no Pi 3 guest fixture/snapshot. The shared
  `arm-a32` core exists for 32-bit code but only as a guest mode inside the
  Pi 4 model.
- **Pi 5**: sbc-emu has no BCM2712/RP1 machine model at all. Its ARM boards
  stop at BCM2711 (Pi 4), RK3588S, RK3288, H3, Tegra X1/X1+ and JH7110. There
  is no Pi 5 firmware/DTB, snapshot or host-hook path to bridge.
- `openhw-pi3` and `openhw-pi5` therefore remain the Pyodide peripheral
  models. rp4a/rp4b are both Pi 4 B only; no alias pretends otherwise.

Other limits: only four host hooks are bridged; the snapshot (15 MB), WASM
(6.4 MB) and SD image (32 MB) are served from this repo, not the network.

## Component sweep (2026-11-29)

`tests/e2e/sbcemu-components.spec.js` inventories all **141** manifests in
`openhw-studio-emulator/src/components/*/manifest.json`. It proves host truth
for **20** component types and leaves **121** explicit `test.skip` cells with
an exact category/reason. The runner now samples **every wired GPIO pin**
(`sbc_gpio_level`) and injects **every host-driven input pin**
(`sbc_gpio_input`), so the four hooks are no longer limited to GPIO17/27.

| family | green types (host truth) | skipped / reason |
|---|---|---|
| GPIO output | `openhw-rgb-led`, `openhw-relay-module`, `openhw-stepper-motor`, `openhw-motor-driver` | 37 protocol/frame types: no generic I2C reply or PWM hook, BusyBox guest has no spidev/i2c-dev |
| GPIO input | `openhw-pushbutton`, `openhw-slide-switch` | 6 timing types (PIR/IR/HC-SR04/encoder/logic analyzer): no microsecond edge-capture hook |
| ADC / analogue | `openhw-potentiometer`, `openhw-slide-potentiometer`, `openhw-ldr-module`, `openhw-soil-moisture-sensor`, `openhw-mq2-gas-sensor`, `openhw-raindrop-pad`, `openhw-analog-joystick`, `openhw-ntc-temperature-sensor`, `openhw-ntc-thermistor` | 1: raindrop-module AO needs a paired pad to set shared state; DS18B20 moved to timing (no 1-Wire hook) |
| BME280 I2C | `openhw-bmp180-breakout`, `openhw-dht22` | other I2C sensors need a generic reply hook absent at upstream `a881bf5` |
| Boards / board variants | — | 39 nested boards: would need a second CPU/engine; rp4b only bridges host hooks |
| Logic | — | 15 gate/74xx/mux/flip-flop types: no logic solver, only GPIO level publication |
| Passive / visual | — | 14 resistor/breadboard/diode/supply/text types: no current/resistance hook |
| Other | — | 12 types with no path beyond the four Pi hooks |

Skip counts: 39 boards, 34 protocol/frame, 15 logic, 14 passive, 12 other, 6 timing, 1 analogue-needs-pad = 121.

WS2812/PWM/1-Wire remain blocked: the pinned guest is
BusyBox (no Python/i2c-dev/spidev), and upstream `wasm/src/lib.rs` at
`a881bf5` has no generic bus-reply or PWM export. Adding one would require a
new C ABI and a rebuilt WASM mirror; this loop did not do that.

## Generic host-device bridge (clone commit `7ea9187`)

The clone's `bcm2711/src/i2c.rs`, `spi.rs`, `fdt.rs` and `wasm/src/lib.rs` add
additive exports: `sbc_i2c_reply(bus,addr,ptr,len)` installs arbitrary I2C
reply bytes, `sbc_i2c_take()/ptr()` drains captured guest writes;
`sbc_spi_reply(ptr,len)` + `sbc_spi_take()/ptr()` do the same for SPI0 CE1;
`sbc_gpio_edges_take(pin)/ptr()` exposes timestamped levels for protocol
timing; `sbc_uart_inject(ptr,len)` batches UART input. Stock Pi behaviour and
the four original hooks are unchanged when the new bridges are unused.

The snapshot gained `/bin/guestbus` (static ARM64 musl helper) and a
`spidev@1` DT node exposing `/dev/spidev0.1`. Rebuilt WASM SHA-256
`2eeef9795cb1fd0f695952456b8aab075a520f862a27e4847f1b1d368d2f5188`;
snapshot SHA-256 `70289434168d275caccab64d41c78050329efb1d17f2fb5f1fb53ba781146404`.
`npm run check:engine-bytes -- --repo-only` remains OK.

PWM remains blocked with an exact source fact: `bcm2711/src/fdt.rs` has no
`pwm` node and no LEDC/PWM register model; `sbc_gpio_edges_take` exposes the
edges but guest BusyBox sysfs toggling cannot hold 20 Hz–20 kHz with the
needed duty precision. 1-Wire (DS18B20) is likewise blocked on timing.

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
