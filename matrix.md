# Board × Protocol Coverage Matrix

- **2026-11-29 (approach A, wired)** — Pi 3 / rp4a (Pi 4) / Pi 5 right-click
  **Engine** selector: `attrs.engine='pyodide'|'unkernel'` persists in the
  circuit and **both are runnable**. `unkernel` now boots a real Debian 13.7
  aarch64 Linux kernel in WASM (generic Linux profile in a Pi board slot,
  NOT a BCM/RP1 emulation), runs guest CPython + `gpiod` verbatim, and drives
  wired host components through the paravirtual gpiochip. Pyodide remains the
  unchanged default; rp4b keeps its sbc-emu identity. Evidence:
  `tests/e2e/pi-unkernel.spec.js`, assets/provenance in
  `src/engines/unkernel/{README,PROVENANCE}.md`.
- **2026-12-01 (e2e authority, this branch, uncommitted)** — one
  `pi-full-matrix.spec.js` run covers all seven board × engine combinations
  with host-truth component assertions and live speed telemetry: **7 passed,
  18 explicitly skipped with exact engine reasons** (`--workers=1`). The
  stale `pi-engine-selector.spec.js` expectations were updated to the wired
  contract (engine `unkernel`, `wired:true`, real Debian boot); its three
  board cells are RED only because the UI menu/banner still carry the
  approach-B "NOT WIRED" wording (see the Pi section below). Build status is
  owned by other agents; this lane changed only e2e specs and this docs hunk.
- **2026-11-29 (superseded approach B)** — the selector originally shipped
  unkernel as selectable-but-NOT-WIRED with a Pyodide fallback; that state is
  gone from the registry/runner. `docs/pi-engine-selector.md` and the UI
  (`ComponentContextMenu.jsx` / `SimulatorPage.jsx`) still describe approach B;
  the updated `pi-engine-selector.spec.js` now asserts the wired contract and
  fails until those UI/docs files are corrected by their owner.

Living tracker of what each board family actually does — and, just as
important, what it does **not**. Every cell carries a **value AND its
reason**. The reason is either a **cell** (a spec file + the serial needle
or telemetry it asserts) or a **file:line** in the engine source. A cell with
no source is not a claim, it is a guess.

- **Also 2026-11-28** — added `openhw-rp4b`: Raspberry Pi 4 B Linux on
  sbc-emu WASM, opt-in, four host hooks proved in `sbcemu-rp4b.spec.js`; the
  Pyodide Pi 4 is now canonically **rp4a** (`openhw-pi4` alias preserved).
- **Last updated: 2026-11-28** — Raspberry Pi 3 B+ / 4 B / 5 board family
  (Pyodide peripheral model): catalog + runner resolution; GPIO/I2C/SPI/PWM
  cells plus ADC, UART (both directions), 1-Wire, DHT22, NeoPixel and servo
  cells green in the browser on all three boards; per-board clock/temp/PWM
  and ADC electrical differences proved; see the new section below.
- **Prior 2026-11-06** — component lane: Pico/Pico 2 I2C sensor reads
  (MPU6050, BMP180, DS1307, ADXL345, FT6206 touch) and the HP4067 mux are now
  green on both boards (engine jsmirror read maps + additive SDD attach).
- **Prior audit 2026-10-22** — every section survey-verified, then
  **audited cell by cell** (lane/matrix-complete audit): the AVR,
  micro:bit and Retro tables were re-swept against the specs that actually
  exist in `tests/e2e/`, the connectivity extras were re-sourced, the
  "Next to prove" queue was re-ordered and owner-tagged, and the
  engine-byte status was re-measured (`npm run check:engine-bytes`).
  The 2026-10-22 audit closed the last holes: every cell now carries a
  value AND a reason (a cell + the serial needle, or a file:line), the
  two rows that were squashed onto one line (`||`) were split back into
  proper rows, the F4 system-block row was brought up to date with the
  f4-cov2 lane (CRC / RNG / CRYP / WWDG / PWR / Clocks / Debug are no
  longer NONE), and the F1 watchdog needle was corrected to the one the
  cell actually asserts.

## How to read this matrix

### Vocabulary

| value | meaning | what the cell must also carry |
|---|---|---|
| `FULL` | the feature works end to end on that board | the e2e cell + the needle/telemetry that cell asserts |
| `PARTIAL` | part of the feature works | the cell AND exactly what is missing |
| `NONE` | the silicon can do it, nothing proves it yet | **why there is no cell** (engine gap / no fixture / blocked upstream on X) |
| `ABSENT` | the silicon does not have it | the silicon fact (no DAC on the ATmega328P, no USB on the classic ESP32, …) |
| `NO-GO` | we deliberately declined it | the reason we declined |
| `RED` | a cell exists and FAILS | the failing spec + the failure signature |
| `PENDING` | reserved for a not-yet-surveyed area | — (this document currently has **zero** PENDING cells: every section is survey-verified) |

### What counts as evidence for `FULL`

1. A **named e2e cell** — `tests/e2e/<file>.spec.js` — that asserts something
   the **other side** observed.
2. The observed thing must live **outside the guest**: a byte the host
   injected and read back, an engine peripheral counter, a device model's
   pixels / levels / timings.
3. The cell must have run on the **repo-pinned engine bytes**
   (`npm run check:engine-bytes` → repo side OK). A green cell on a
   hand-copied engine byte set proves nothing about the deployed app — see
   "Engine byte status".

### A guest's own "OK" print is NOT proof

`Serial.println("OK")` proves the guest reached the print — nothing more.
The proof is what the **other side** observed. A cell that only asserts the
guest's own print is `PARTIAL`, and the missing observation is named in the
cell. (Example: the micro:bit button-A cell is FULL because the **engine**
reports the edge and the host observes the press, not because the guest says
it saw one.)

### Time facts are asserted in guest-time quanta

Timing claims are stated in **guest time** — the simulated machine's own
clock — never in wall-clock milliseconds: "the guest clock advanced by
exactly one `delay(2000)` quantum", "50 of 50 sample pairs exactly +2000
guest-ms". Wall-clock numbers describe the **host**, not the board, and they
move with host load; a cell that asserted a wall-clock floor would be a
host-speed test wearing a board's clothes (the F4 `stm32f4-clock` cell
originally did exactly that and failed on a slow host although the clock was
fine). Where a **ratio** matters (the F4 tickMHz divider) the cell states
the mechanism and deliberately makes **no** acceleration claim, because one
run cannot measure one.

### Rows that are not protocol columns

Some rows are not protocol columns but **system blocks** (CRC / RNG / HASH /
watchdog / EXTI / clocks / backup) and some are not rows at all but
**cross-family features** (the connectivity extras). Same vocabulary, same
proof standard.

## Engine byte status (measured 2026-10-20)

The bytes every board runs on live in **this repo** (committed) and in the
engine **owner's live folder** (rebuilt every few minutes while CPU work is
in flight). Dev, `npm run build`, the deployed container and the `/vendor`
runtime fallback all load the **repo-pinned** snapshot; the owner folders are
**moving targets** and can never be the deploy artifact (an alias to them
is a hard build failure in CI — the container checks out only this repo).

`npm run check:engine-bytes` re-measures this table. It is **READ ONLY**
and fails **only** when the repo side is broken (a pinned file missing, or a
repo copy that drifted away from its pinned primary). A different owner
folder is *information*, not a failure.

| engine (families) | owner folder | pinned path (repo) | pinned md5 | owner folder md5 **today** | verdict |
|---|---|---|---|---|---|
| STM32F1 | `~/Documents/stm32 emu blue pill/pkg` | `src/engines/stm32f1-emu/pkg/{stm32_bluepill_wasm.js, stm32_bluepill_wasm_bg.wasm, emulator.js, stm32f1.js}` | `43c24f16` + **`641abe52`** + `091a0746` + `f2cff22c` | `43c24f16` + `641abe52` + `091a0746` + `f2cff22c` | **SAME** — owner history: glue unchanged since `1e2658b`, wasm rebuilt with the same glue at `6f22bd7`; matched set refreshed 2026-11-29 |
| Pico / Pico 2 | `~/Documents/rp2350/Pico-emu/web` | `src/engines/pico-emu/{picoemu.wasm.js, picoemu.wasm.wasm}` | `6db7199b` + `c52436a0` | `6db7199b` + `c52436a0` | **SAME** — one matched pair |
| Pico OpenHW fork | — (we build it) | `public/wasm/picoemu-fork.wasm.wasm` | `863559a3` | — | **N/A** — repo-only, deliberately not the owner bytes |
| ESP32 / ESP32-CAM | `~/Documents/esp32 emu/dist/sab` | `src/engines/esp32-emu/dist/sab/{worker-proxy.js, worker-entry.js}` | `3c5c1866` + `4afe24dd` | **no `dist/` at all** | **NOT BUILT** — the owner deleted the build output; the repo snapshot is the only thing that runs |
| ESP32 engine wasm + ROM | `~/Documents/esp32 emu/src/engine/esp-xtensa` | `public/wasm/esp_engine_wasm.wasm` + `public/firmware/esp32-v3-rom.bin` | `d6d17d79` + `445981c7` | `d1c08b41` + `445981c7` | **DIFFERENT** — the repo copy carries the OpenHW patches on purpose |
| STM32F4 | `~/Documents/stm32 F4/site` | `src/engines/stm32f4-emu/` + `public/vendor/board-engines/stm32f4-emu/site/**` + `public/wasm/stm32_periph_wasm_bg.wasm` | glue `5df75c9a` + wasm `eaa153aa` + facade `3dcca2e2`/`1f36d0ed` + loader `abd3334f` | glue `5df75c9a` + wasm `eaa153aa` + facade `3dcca2e2`/`1f36d0ed` + loader `abd3334f` | **SAME — owner build refreshed 2026-11-28 (CMP.W + enclosing-loop TB).** Retired the npm pair; `vite.config.js` aliases `stm32f4-emu/*` to the owner folder in dev and the pinned mirror in snapshot/CI. Runner passes `tb: true, tbMinRun: 600` (board attr `tb:off` opts out). See the benchmark section at the end of this file. |
| micro:bit v2 | `~/Documents/microbit-v2/demo/pkg` | `public/vendor/board-engines/microbit/*` + `src/worker/engines/microbit/*` + `public/wasm/nrf52833_periph_wasm_bg.wasm` | `5ba8007f` + `ec355ec4` | `5ba8007f` + `ec355ec4` | **SAME** |
| Retro (8086 family) | `~/Documents/8086/pkg` | `public/vendor/board-engines/8086emu/multi_cpu_emu.js` + `public/wasm/multi_cpu_emu_bg.wasm` | `9832e032` + `fa53c0f2` | `9832e032` + `fa53c0f2` | **SAME** |
| AVR (Uno / Mega / Nano / Tiny) | — (pure-JS npm package) | `node_modules/avr8js` 0.21.0 (pinned by `package-lock.json`) | — | — | **N/A** — no owner build; the npm package *is* the engine |

The full protocol — refresh only from a **stable** owner build, always take
glue + wasm + facade from **one** build, run the check before *and* after,
re-run that engine's cells afterwards — is in `docs/engine-bytes.md`, and the
per-engine recipe lives next to the bytes
(`src/engines/<engine>/README.md`, `public/vendor/board-engines/<engine>/README.md`).

## STM32F1 (survey-verified 2026-10-09; engine bytes re-pinned 2026-10-20 — the shipped app was resolving the STALE npm `stm32f1-emu` build, which turned the SoftSerial RX loopback + I2C-RTC cells RED and was the real cause of the DHT RED; with the pinned owner engine bytes DHT22 is green on every F1 board and all other stm32* cells stay green)

**Engine bytes:** repo-pinned `src/engines/stm32f1-emu/pkg/` — glue `43c24f16` + wasm `641abe52` + facade `091a0746`/`f2cff22c`, all from **ONE** build (135 wasm exports). Owner history verified 2026-11-29: glue last changed at `1e2658b` (2026-10-10), wasm rebuilt with that same glue at `6f22bd7` (2026-10-20); `pkg/` and `site/` both carry the matched pair. The old `d1e69c28` pin was from the earlier matched build. Refresh recipe: `src/engines/stm32f1-emu/README.md`.

| Board | UART | SoftSerial | I2C | SPI | ADC | PWM | DAC | DMA | GPIO-in | RTC | CAN-2.0 | CAN-FD | I2S | 1-Wire/DHT | USB-DEV | USB-HOST | ETH | SDIO | SD-SPI | MicroPython | Display-ext |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openhw-stm32-bluepill | FULL (TX seen by the host — cell multi-board-uart, needle `HELLO_F1A`; the HW-UART RX loopback is unproven on every F1 board, see the family note) | FULL (TX+RX loopback — cell stm32-softserial, needle `SS_RX:` (the host's injected byte came back out of the guest's software UART); TX alone is stm32-softserial-tx → `F1SS_TX_TICK`) | FULL (OLED+LCD+MPU+BMP — cell stm32f1-i2c-sweep, needle `SWEEP_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the LCD2004 cell stm32-i2c → `F1_LCD_READY`, the MPU6050 cell stm32-mpu6050 → `MPU_ACC:`, the BMP180 cell stm32-bmp180 → `BMP_UT:`) | FULL (2026-10-20: the guest READS an SPI slave — SPI NOR flash JEDEC ID C8 40 16 + one data byte A5 over SPI1, 6/6 boards; the MFRC522 VersionReg reads 92 on the bluepill; cell stm32f1-spi-miso, needle `MISO_OK` (the JEDEC ID + data byte the guest read back). The F1 engine's MISO queue is only consumed when a device is attached to the bus (engine src/peripherals/spi.rs, the DR-write arm) — the runner now attaches the engine's own flash model, which is what unblocked SPI reads) | FULL (cell stm32-adc, needle `F1ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32-pwm, needle `F1PWM_SET` + the host's LED model telemetry) | ABSENT (no DAC in the STM32F1 die — the F1 engine's chip table has no dac entry) | FULL (DMA1 M2M 16 words + TCIF1 — cell stm32f1-dma, needles `BPDMA_SUM:65656` + `BPDMA_BAD:0`) | FULL (cell stm32-gpio-in, needle `GPIOIN_READY` + the guest's own `PB0=1` / `PB1=0` levels) | FULL (cell stm32-rtc, needle `RTC_NOW:` — the host's DS1307 clock reached the guest over I2C) | FULL (bxCAN loopback — cell stm32-can, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8` frame) | NO-GO (bxCAN classic-only) | NONE (SPI2/I2S-mux, no cell) | FULL (2026-10-20, pinned owner engine bytes: BP 8/8 runs, exact 24.00/50.00 (cell stm32-dht22, needle `DHT_READ`); the RED was the stale npm engine build — per-read nan intermittency itself persists, ~1 in 8 reads) | FULL (2026-10-20: USB-FS control-plane enumeration — bus reset + device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, host-observed; cell stm32f1-usb, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89` (the cell asserts rxCount >= 80). The engine USB model is ONE model for all F1 boards (engine src/peripherals/usb.rs) and the runner host machine is one code path — proven on ALL SIX F1 boards 2026-10-22 - the cell now runs per board type (6/6 green, each board's own run: sink enumState=enumerated, rxCount=89 (the cell asserts rxCount >= 80)); no CDC data phase yet) | ABSENT (every engine USB model is device-only — the guest cannot enumerate a host; see Deliberately out of scope) | ABSENT (no Ethernet MAC on the STM32F1 die) | ABSENT (no SDIO controller on the STM32F1 — the SD path is SPI, see the SD-SPI column) | PARTIAL (2026-10-20: the SD card's SPI answers DO reach the guest (R1 0x01, CMD8 01 00 00 01 AA, OCR 00 C0 FF 80 00) but they land one COMMAND late, so no SD driver can be written and the CMD17 block data is not byte-comparable. The F1 engine has NO SPI-mode SD device: ext_devices.sd_card is the SDIO backing store and the engine binds only spi_flash/lcd/touchscreen/usart_probe to the SPI bus (engine src/ext_devices/mod.rs:50-89), so the card answers through the runner's JS bridge, whose MISO is injected at the engine drain (stm32f1-runner.ts, the onTransfer arm). The F4 avoids this with the engine-native ext_devices.spi_sd (stm32f4-runner.ts:262-266). OWNER ASK: port the F4 engine's SPI-mode SD device to the F1 engine) | NONE (no F1 image: public/firmware ships micropython only for esp32 / rp2040 / rp2350 / microbit, and the F1 board families register firmware: ['arduino-sketch'] only — src/worker/boards-registry.ts:169, 179, 189, 199; the F1 runner has no MicroPython REPL-inject path, unlike esp32-runner.ts:34) | FULL (OLED+LCD+MAX7219+595 — cell stm32f1-sweep, needle `SWEEP_DRAWN` (the host's MAX7219 model showed the digits); OLED: stm32f1-i2c-sweep → `SWEEP_DRAWN` + vramFillPercent; LCD2004: stm32-i2c → `F1_LCD_READY`; 74HC595: stm32-595 → `SR_LATCHED`) |
| openhw-stm32-maple-mini | FULL (TX seen by the host — cell multi-board-uart, needle `HELLO_F1MAPLE`; the HW-UART RX loopback is unproven, see the family note) | FULL (TX+RX — cell stm32f1-maple-cb-2, needle `SS_RX:` — the host's injected byte came back out of the guest's software UART) | FULL (OLED — cell stm32f1-i2c-sweep, needle `SWEEP_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the DS1307 RTC rides the same bus — cell stm32f1-maple-cb-2 → `RTC_NOW:`) | FULL (2026-10-20: the guest READS an SPI slave — SPI NOR flash JEDEC ID C8 40 16 + one data byte A5 over SPI1, 6/6 boards; the MFRC522 VersionReg reads 92 on the bluepill; cell stm32f1-spi-miso, needle `MISO_OK` (the JEDEC ID + data byte the guest read back). The F1 engine's MISO queue is only consumed when a device is attached to the bus (engine src/peripherals/spi.rs, the DR-write arm) — the runner now attaches the engine's own flash model, which is what unblocked SPI reads) | FULL (cell stm32f1-maple-cb, needle `MAPLEADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f1-maple-cb, needle `MAPLEPWM_SET` + the host's LED model telemetry) | ABSENT (no DAC in the STM32F1 die — the F1 engine's chip table has no dac entry) | FULL (TCIF1 — cell stm32f1-dma, needles `MAPLEDMA_SUM:65656` + `MAPLEDMA_BAD:0`) | FULL (cell stm32f1-maple-cb, needle `MAPLEGPIOIN_READY` + the guest's `PB0=…` / `PB1=…` levels) | FULL (cell stm32f1-maple-cb-2, needle `RTC_NOW:` — the host's DS1307 clock reached the guest over I2C) | FULL (exact loopback — cell stm32f1-maple-cb-2, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8` frame) | NO-GO (bxCAN is classic-only — there is no CAN-FD controller on the F1 silicon) | NONE (the F1 engine exposes no I2S peripheral on SPI2 — no cell exists; the same engine gap on every F1 board) | FULL (2026-10-20, pinned owner engine bytes: MP green via stm32f1-maple-cb-2, exact 24.00/50.00; per-read nan intermittency persists) | FULL (2026-10-20: USB-FS control-plane enumeration — bus reset + device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, host-observed; cell stm32f1-usb, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89` (the cell asserts rxCount >= 80). The engine USB model is ONE model for all F1 boards (engine src/peripherals/usb.rs) and the runner host machine is one code path — proven on ALL SIX F1 boards 2026-10-22 - the cell now runs per board type (6/6 green, each board's own run: sink enumState=enumerated, rxCount=89 (the cell asserts rxCount >= 80)); no CDC data phase yet) | ABSENT (every engine USB model is device-only — the guest cannot enumerate a host; see Deliberately out of scope) | ABSENT (no Ethernet MAC on the STM32F1 die) | ABSENT (no SDIO controller on the STM32F1 — the SD path is SPI, see the SD-SPI column) | PARTIAL (2026-10-20: the SD card's SPI answers DO reach the guest (R1 0x01, CMD8 01 00 00 01 AA, OCR 00 C0 FF 80 00) but they land one COMMAND late, so no SD driver can be written and the CMD17 block data is not byte-comparable. The F1 engine has NO SPI-mode SD device: ext_devices.sd_card is the SDIO backing store and the engine binds only spi_flash/lcd/touchscreen/usart_probe to the SPI bus (engine src/ext_devices/mod.rs:50-89), so the card answers through the runner's JS bridge, whose MISO is injected at the engine drain (stm32f1-runner.ts, the onTransfer arm). The F4 avoids this with the engine-native ext_devices.spi_sd (stm32f4-runner.ts:262-266). OWNER ASK: port the F4 engine's SPI-mode SD device to the F1 engine) | NONE (no F1 image: public/firmware ships micropython only for esp32 / rp2040 / rp2350 / microbit, and the F1 board families register firmware: ['arduino-sketch'] only — src/worker/boards-registry.ts:169, 179, 189, 199; the F1 runner has no MicroPython REPL-inject path, unlike esp32-runner.ts:34) | FULL (sweep OLED+MAX7219 — cell stm32f1-sweep, needle `SWEEP_DRAWN` (the host's MAX7219 model showed the digits); OLED: stm32f1-i2c-sweep → `SWEEP_DRAWN` + vramFillPercent) |
| openhw-stm32f103cb | FULL (TX seen by the host — cell stm32f1-maple-cb, needle `CBADC_VAL:` (the guest's USART1 bytes reached the host); this board has no multi-board-uart row) | FULL (TX+RX — cell stm32f1-maple-cb-2, needle `SS_RX:` — the host's injected byte came back out of the guest's software UART) | FULL (OLED — cell stm32f1-i2c-sweep, needle `SWEEP_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the DS1307 RTC rides the same bus — cell stm32f1-maple-cb-2 → `RTC_NOW:`) | FULL (2026-10-20: the guest READS an SPI slave — SPI NOR flash JEDEC ID C8 40 16 + one data byte A5 over SPI1, 6/6 boards; the MFRC522 VersionReg reads 92 on the bluepill; cell stm32f1-spi-miso, needle `MISO_OK` (the JEDEC ID + data byte the guest read back). The F1 engine's MISO queue is only consumed when a device is attached to the bus (engine src/peripherals/spi.rs, the DR-write arm) — the runner now attaches the engine's own flash model, which is what unblocked SPI reads) | FULL (cell stm32f1-maple-cb, needle `CBADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f1-maple-cb, needle `CBPWM_SET` + the host's LED model telemetry) | ABSENT (no DAC in the STM32F1 die — the F1 engine's chip table has no dac entry) | FULL (TCIF1 — cell stm32f1-dma, needles `CBDMA_SUM:65656` + `CBDMA_BAD:0`) | FULL (cell stm32f1-maple-cb, needle `CBGPIOIN_READY` + the guest's `PB0=…` / `PB1=…` levels) | FULL (cell stm32f1-maple-cb-2, needle `RTC_NOW:` — the host's DS1307 clock reached the guest over I2C) | FULL (exact loopback — cell stm32f1-maple-cb-2, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8` frame) | NO-GO (bxCAN is classic-only — there is no CAN-FD controller on the F1 silicon) | NONE (the F1 engine exposes no I2S peripheral on SPI2 — no cell exists; the same engine gap on every F1 board) | FULL (2026-10-20, pinned owner engine bytes: CB green via stm32f1-maple-cb-2, exact 24.00/50.00; per-read nan intermittency persists) | FULL (2026-10-20: USB-FS control-plane enumeration — bus reset + device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, host-observed; cell stm32f1-usb, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89` (the cell asserts rxCount >= 80). The engine USB model is ONE model for all F1 boards (engine src/peripherals/usb.rs) and the runner host machine is one code path — proven on ALL SIX F1 boards 2026-10-22 - the cell now runs per board type (6/6 green, each board's own run: sink enumState=enumerated, rxCount=89 (the cell asserts rxCount >= 80)); no CDC data phase yet) | ABSENT (every engine USB model is device-only — the guest cannot enumerate a host; see Deliberately out of scope) | ABSENT (no Ethernet MAC on the STM32F1 die) | ABSENT (no SDIO controller on the STM32F1 — the SD path is SPI, see the SD-SPI column) | PARTIAL (2026-10-20: the SD card's SPI answers DO reach the guest (R1 0x01, CMD8 01 00 00 01 AA, OCR 00 C0 FF 80 00) but they land one COMMAND late, so no SD driver can be written and the CMD17 block data is not byte-comparable. The F1 engine has NO SPI-mode SD device: ext_devices.sd_card is the SDIO backing store and the engine binds only spi_flash/lcd/touchscreen/usart_probe to the SPI bus (engine src/ext_devices/mod.rs:50-89), so the card answers through the runner's JS bridge, whose MISO is injected at the engine drain (stm32f1-runner.ts, the onTransfer arm). The F4 avoids this with the engine-native ext_devices.spi_sd (stm32f4-runner.ts:262-266). OWNER ASK: port the F4 engine's SPI-mode SD device to the F1 engine) | NONE (no F1 image: public/firmware ships micropython only for esp32 / rp2040 / rp2350 / microbit, and the F1 board families register firmware: ['arduino-sketch'] only — src/worker/boards-registry.ts:169, 179, 189, 199; the F1 runner has no MicroPython REPL-inject path, unlike esp32-runner.ts:34) | FULL (cell stm32f1-sweep, needle `SWEEP_DRAWN` — the host's MAX7219 model showed the digits on this board too; OLED: stm32f1-i2c-sweep → `SWEEP_DRAWN` + vramFillPercent) |
| openhw-stm32-gd32f103c8 | FULL (TX seen by the host — cell stm32-gd32-uart, needle `HELLO_GC8`; the HW-UART RX loopback is unproven, see the family note) | FULL (TX+RX loopback — cell stm32-gd32-wave2, needle `SS_RX:` — the host's injected byte came back out of the guest's software UART) | FULL (OLED+RTC — cell stm32f1-i2c-sweep, needle `SWEEP_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the DS1307 RTC rides the same bus — cell stm32-gd32-wave2 → `RTC_NOW:`) | FULL (2026-10-20: the guest READS an SPI slave — SPI NOR flash JEDEC ID C8 40 16 + one data byte A5 over SPI1, 6/6 boards; the MFRC522 VersionReg reads 92 on the bluepill; cell stm32f1-spi-miso, needle `MISO_OK` (the JEDEC ID + data byte the guest read back). The F1 engine's MISO queue is only consumed when a device is attached to the bus (engine src/peripherals/spi.rs, the DR-write arm) — the runner now attaches the engine's own flash model, which is what unblocked SPI reads) | FULL (cell stm32-gd32-analog, needle `GC8ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32-gd32-analog, needle `GC8PWM_SET` + the host's LED model telemetry) | ABSENT (no DAC in the STM32F1/GD32F1 die — the F1 engine's chip table has no dac entry) | FULL (TCIF1 — cell stm32-gd32-core, needles `GC8DMA_SUM:65656` + `GC8DMA_BAD:0`) | FULL (cell stm32-gd32-analog, needle `GC8GPIOIN_READY` + the guest's `PB0=…` / `PB1=…` levels) | FULL (SET — cell stm32-gd32-wave2, needle `RTC_NOW:` — the host's DS1307 clock reached the guest over I2C) | FULL (bxCAN loopback — cell stm32-gd32-wave2, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8` frame) | NO-GO (bxCAN classic-only) | NONE (SPI2/I2S-mux, no cell) | FULL (2026-10-20, pinned owner engine bytes: gd32-wave2 DHT green, exact 24.00/50.00 (cell stm32-gd32-wave2, needle `DHT_READ`); per-read nan intermittency persists) | FULL (2026-10-20: USB-FS control-plane enumeration — bus reset + device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, host-observed; cell stm32f1-usb, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89` (the cell asserts rxCount >= 80). The engine USB model is ONE model for all F1 boards (engine src/peripherals/usb.rs) and the runner host machine is one code path — proven on ALL SIX F1 boards 2026-10-22 - the cell now runs per board type (6/6 green, each board's own run: sink enumState=enumerated, rxCount=89 (the cell asserts rxCount >= 80)); no CDC data phase yet) | ABSENT (every engine USB model is device-only — the guest cannot enumerate a host; see Deliberately out of scope) | ABSENT (no Ethernet MAC on the STM32F1/GD32F1 die) | ABSENT (no SDIO controller on the STM32F1/GD32F1 — the SD path is SPI, see the SD-SPI column) | PARTIAL (2026-10-20: the SD card's SPI answers DO reach the guest (R1 0x01, CMD8 01 00 00 01 AA, OCR 00 C0 FF 80 00) but they land one COMMAND late, so no SD driver can be written and the CMD17 block data is not byte-comparable. The F1 engine has NO SPI-mode SD device: ext_devices.sd_card is the SDIO backing store and the engine binds only spi_flash/lcd/touchscreen/usart_probe to the SPI bus (engine src/ext_devices/mod.rs:50-89), so the card answers through the runner's JS bridge, whose MISO is injected at the engine drain (stm32f1-runner.ts, the onTransfer arm). The F4 avoids this with the engine-native ext_devices.spi_sd (stm32f4-runner.ts:262-266). OWNER ASK: port the F4 engine's SPI-mode SD device to the F1 engine) | NONE (no F1 image: public/firmware ships micropython only for esp32 / rp2040 / rp2350 / microbit, and the F1 board families register firmware: ['arduino-sketch'] only — src/worker/boards-registry.ts:169, 179, 189, 199; the F1 runner has no MicroPython REPL-inject path, unlike esp32-runner.ts:34) | PARTIAL (OLED+MAX7219) |
| openhw-stm32-gd32f103cb | FULL (TX seen by the host — cell stm32-gd32-uart, needle `HELLO_GCB`, and multi-board-uart → `HELLO_F1GD32`; the HW-UART RX loopback is unproven, see the family note) | FULL (TX+RX loopback — cell stm32-gd32-wave2, needle `SS_RX:` — the host's injected byte came back out of the guest's software UART) | FULL (OLED+RTC — cell stm32f1-i2c-sweep, needle `SWEEP_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the DS1307 RTC rides the same bus — cell stm32-gd32-wave2 → `RTC_NOW:`) | FULL (2026-10-20: the guest READS an SPI slave — SPI NOR flash JEDEC ID C8 40 16 + one data byte A5 over SPI1, 6/6 boards; the MFRC522 VersionReg reads 92 on the bluepill; cell stm32f1-spi-miso, needle `MISO_OK` (the JEDEC ID + data byte the guest read back). The F1 engine's MISO queue is only consumed when a device is attached to the bus (engine src/peripherals/spi.rs, the DR-write arm) — the runner now attaches the engine's own flash model, which is what unblocked SPI reads) | FULL (cell stm32-gd32-analog, needle `GCBADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32-gd32-analog, needle `GCBPWM_SET` + the host's LED model telemetry) | ABSENT (no DAC in the STM32F1/GD32F1 die — the F1 engine's chip table has no dac entry) | FULL (TCIF1 — cell stm32-gd32-core, needles `GCBDMA_SUM:65656` + `GCBDMA_BAD:0`) | FULL (cell stm32-gd32-analog, needle `GCBGPIOIN_READY` + the guest's `PB0=…` / `PB1=…` levels) | FULL (SET — cell stm32-gd32-wave2, needle `RTC_NOW:` — the host's DS1307 clock reached the guest over I2C) | FULL (bxCAN loopback — cell stm32-gd32-wave2, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8` frame) | NO-GO (bxCAN classic-only) | NONE (SPI2/I2S-mux, no cell) | FULL (2026-10-20, pinned owner engine bytes: gd32-wave2 DHT green, exact 24.00/50.00 (cell stm32-gd32-wave2, needle `DHT_READ`); per-read nan intermittency persists) | FULL (2026-10-20: USB-FS control-plane enumeration — bus reset + device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, host-observed; cell stm32f1-usb, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89` (the cell asserts rxCount >= 80). The engine USB model is ONE model for all F1 boards (engine src/peripherals/usb.rs) and the runner host machine is one code path — proven on ALL SIX F1 boards 2026-10-22 - the cell now runs per board type (6/6 green, each board's own run: sink enumState=enumerated, rxCount=89 (the cell asserts rxCount >= 80)); no CDC data phase yet) | ABSENT (every engine USB model is device-only — the guest cannot enumerate a host; see Deliberately out of scope) | ABSENT (no Ethernet MAC on the STM32F1/GD32F1 die) | ABSENT (no SDIO controller on the STM32F1/GD32F1 — the SD path is SPI, see the SD-SPI column) | PARTIAL (2026-10-20: the SD card's SPI answers DO reach the guest (R1 0x01, CMD8 01 00 00 01 AA, OCR 00 C0 FF 80 00) but they land one COMMAND late, so no SD driver can be written and the CMD17 block data is not byte-comparable. The F1 engine has NO SPI-mode SD device: ext_devices.sd_card is the SDIO backing store and the engine binds only spi_flash/lcd/touchscreen/usart_probe to the SPI bus (engine src/ext_devices/mod.rs:50-89), so the card answers through the runner's JS bridge, whose MISO is injected at the engine drain (stm32f1-runner.ts, the onTransfer arm). The F4 avoids this with the engine-native ext_devices.spi_sd (stm32f4-runner.ts:262-266). OWNER ASK: port the F4 engine's SPI-mode SD device to the F1 engine) | NONE (no F1 image: public/firmware ships micropython only for esp32 / rp2040 / rp2350 / microbit, and the F1 board families register firmware: ['arduino-sketch'] only — src/worker/boards-registry.ts:169, 179, 189, 199; the F1 runner has no MicroPython REPL-inject path, unlike esp32-runner.ts:34) | PARTIAL (OLED+MAX7219) |
| openhw-stm32-gd32f103rb | FULL (TX seen by the host — cell stm32-gd32-uart, needle `HELLO_GRB`; the HW-UART RX loopback is unproven, see the family note) | FULL (TX+RX loopback — cell stm32-gd32-wave2, needle `SS_RX:` — the host's injected byte came back out of the guest's software UART) | FULL (OLED+RTC — cell stm32f1-i2c-sweep, needle `SWEEP_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the DS1307 RTC rides the same bus — cell stm32-gd32-wave2 → `RTC_NOW:`) | FULL (2026-10-20: the guest READS an SPI slave — SPI NOR flash JEDEC ID C8 40 16 + one data byte A5 over SPI1, 6/6 boards; the MFRC522 VersionReg reads 92 on the bluepill; cell stm32f1-spi-miso, needle `MISO_OK` (the JEDEC ID + data byte the guest read back). The F1 engine's MISO queue is only consumed when a device is attached to the bus (engine src/peripherals/spi.rs, the DR-write arm) — the runner now attaches the engine's own flash model, which is what unblocked SPI reads) | FULL (cell stm32-gd32-analog, needle `GRBADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32-gd32-analog, needle `GRBPWM_SET` + the host's LED model telemetry) | ABSENT (no DAC in the STM32F1/GD32F1 die — the F1 engine's chip table has no dac entry) | FULL (TCIF1 — cell stm32-gd32-core, needles `GRBDMA_SUM:65656` + `GRBDMA_BAD:0`) | FULL (cell stm32-gd32-analog, needle `GRBGPIOIN_READY` + the guest's `PB0=…` / `PB1=…` levels) | FULL (SET — cell stm32-gd32-wave2, needle `RTC_NOW:` — the host's DS1307 clock reached the guest over I2C) | FULL (bxCAN loopback — cell stm32-gd32-wave2, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8` frame) | NO-GO (bxCAN classic-only) | NONE (SPI2/I2S-mux, no cell) | FULL (2026-10-20, pinned owner engine bytes: gd32-wave2 DHT green, exact 24.00/50.00 (cell stm32-gd32-wave2, needle `DHT_READ`); per-read nan intermittency persists) | FULL (2026-10-20: USB-FS control-plane enumeration — bus reset + device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, host-observed; cell stm32f1-usb, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89` (the cell asserts rxCount >= 80). The engine USB model is ONE model for all F1 boards (engine src/peripherals/usb.rs) and the runner host machine is one code path — proven on ALL SIX F1 boards 2026-10-22 - the cell now runs per board type (6/6 green, each board's own run: sink enumState=enumerated, rxCount=89 (the cell asserts rxCount >= 80)); no CDC data phase yet) | ABSENT (every engine USB model is device-only — the guest cannot enumerate a host; see Deliberately out of scope) | ABSENT (no Ethernet MAC on the STM32F1/GD32F1 die) | ABSENT (no SDIO controller on the STM32F1/GD32F1 — the SD path is SPI, see the SD-SPI column) | PARTIAL (2026-10-20: the SD card's SPI answers DO reach the guest (R1 0x01, CMD8 01 00 00 01 AA, OCR 00 C0 FF 80 00) but they land one COMMAND late, so no SD driver can be written and the CMD17 block data is not byte-comparable. The F1 engine has NO SPI-mode SD device: ext_devices.sd_card is the SDIO backing store and the engine binds only spi_flash/lcd/touchscreen/usart_probe to the SPI bus (engine src/ext_devices/mod.rs:50-89), so the card answers through the runner's JS bridge, whose MISO is injected at the engine drain (stm32f1-runner.ts, the onTransfer arm). The F4 avoids this with the engine-native ext_devices.spi_sd (stm32f4-runner.ts:262-266). OWNER ASK: port the F4 engine's SPI-mode SD device to the F1 engine) | NONE (no F1 image: public/firmware ships micropython only for esp32 / rp2040 / rp2350 / microbit, and the F1 board families register firmware: ['arduino-sketch'] only — src/worker/boards-registry.ts:169, 179, 189, 199; the F1 runner has no MicroPython REPL-inject path, unlike esp32-runner.ts:34) | PARTIAL (OLED+MAX7219) |

UART note: all FULL cells prove TX; HW-UART RX loopback unproven (SW-UART RX
proven on bluepill only).
Engine-bytes note (2026-10-20): under the stale npm `stm32f1-emu` build the
SoftSerial RX loopback (stm32-softserial) and the I2C RTC readback
(stm32-rtc) cells were RED — the npm wasm delivers pin events as
(port,pin,level) triples, so the runner loses the engine-domain edge stamp
and hunts coarsely. With the pinned owner engine bytes (src/engines/
stm32f1-emu — glue+wasm+facade from ONE build) both are green. See
"Infra notes" for the byte set and the resolution point.
F1 coverage lane 2026-10-20 (lane/f1-cov2): the SPI column is now FULL on
all six boards — the guest READS an SPI slave. Root cause of the old
"MISO-read gap": the F1 engine's SPI peripheral only consumes the MISO
injection queue when an ext device is attached to the bus (engine
src/peripherals/spi.rs, the DR-write arm reads the injected byte inside
the `if let Some(ref d) = device` branch and otherwise hard-codes 0xFF),
and the F1 runner attached only I2C devices — so every SPI read on the F1
clocked in 0xFF. The runner now attaches the engine's own SPI NOR-flash
model to SPI1 (board attr `spiFlash`, or automatically when the circuit
has a JS SPI slave); that model answers the JEDEC ID (0x9F) and data
reads (0x03) IN-CLOCK, and its presence also re-enables the injection
queue for the JS slave models (those land one transfer late — the
MFRC522 cell documents it). Engine bytes: the repo-pinned pair
(glue 43c24f16 + wasm d1e69c28) — the owner's live folder now holds a
mismatched pair (new wasm 641abe52 with the old glue), so every cell in
this lane ran against the repo-pinned bytes. (Addendum 2026-11-29: the
owner history shows the glue never changed — 641abe52 is the wasm from
the SAME build, so the repo now pins that matched pair; see §Engine bytes
above.)
Specs: stm32-can, stm32-softserial(+tx), stm32-dht22, stm32-rtc, stm32-gpio-in,
stm32-i2c, stm32-spi, stm32-595, stm32-adc, stm32-pwm, stm32-mpu6050,
stm32-bmp180, stm32f1-sweep, stm32f1-i2c-sweep,
stm32f1-maple-cb (6/6), stm32f1-maple-cb-2 (8/8), stm32f1-dma (3/3),
stm32f1-crc (3/3), stm32f1-sys (9/9: IWDG/EXTI/BKP, all three boards),
stm32f1-spi-miso (7/7: MFRC522 VersionReg 92 + SPI NOR flash JEDEC
C8 40 16 / data A5, six boards),
stm32f1-pwr-clk (3/3: PVD vs the modeled supply + the RCC clock tree),
stm32f1-dbg (2/2: DBGMCU IDCODE per chip), stm32f1-usb (6/6: USB-FS
control-plane enumeration, one run per F1 board),
stm32-gd32-uart (3/3), stm32-gd32-analog (9/9),
stm32-gd32-core (15/15: DMA/CRC/WDG/EXTI/BKP),
stm32-gd32-wave2 (12/12: softserial/RTC/DHT/CAN),
stm32f1-inputs (4/4, 2026-11-03 — real DOM component interaction with the
guest as the judge: pushbutton held (`BTN:` 1→0→1), slide switch flipped
MID-RUN both ways (`SWI:` 1→0→1), 4x4 membrane keypad key '5' (`KEY:none` →
`KEY:11` → `KEY:none`, external 10k pull-ups on the columns), analog
joystick both axes leave mid-rail (`JOYX:`/`JOYY:`). Runner changes this
round (arm-runner-base.ts): inputs are now a DC netlist — a wire-only
union-find net map (pinToNet stays as-is: it bridges resistor bodies for
output fan-out, which merges every pulled-up keypad column into the rail
net) + an MNA solve over rails/resistors/contacts, written back onto the
component pins and pushed to the guest. F1/F4 `gpio_set_input` stores the
level (`readInput()` follows) but the IDR bit the firmware reads only moves
on an observed edge, so a level static from reset read 0 forever; the
runner now pre-polls BEFORE the first step and mirrors the level into IDR
via periphRead/periphWrite (OWNER ASK: latch the level on load instead).
Keypad spec bug fixed: the sketch used `'PA4'` character literals, not pin
macros.

## STM32F4 (survey-verified 2026-10-09; chip flags from engine CHIPS table)

**Engine bytes:** repo-pinned `src/engines/stm32f4-emu/` (bundle/CI) + `public/vendor/board-engines/stm32f4-emu/site/` (runtime fallback) + `public/wasm/stm32_periph_wasm_bg.wasm` — glue `5df75c9a` + wasm `eaa153aa` + facade `3dcca2e2`/`1f36d0ed` + loader `abd3334f`, all from the owner build refreshed 2026-11-28 (glue unchanged, wasm rebuilt). The npm pair is retired (`OPENHW_F4_ENGINE=npm` is benchmark-only). Refresh recipe: `src/engines/stm32f4-emu/README.md`.

| Board | UART | I2C | SPI | ADC | PWM | DAC | DMA | GPIO-in | RTC | CAN-2.0 | CAN-FD | I2S | 1-Wire | USB-DEV | USB-HOST | ETH | SDIO | SD-SPI/FS | LTDC | DCMI | QSPI | FSMC | SAI | MicroPython | Display-ext |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openhw-stm32f4 (F407 disco) | FULL (cell stm32f4-sweep, needle `F4SWEEP_TICK` — the host read the guest's USART bytes on every F4 die; note multi-board-uart does NOT assert F4 serial, it is a known package gap) | FULL (OLED — cell stm32-i2c, needle `F4_OLED_READY` + the host's SSD1306 model telemetry `vramFillPercent`) | FULL (MAX7219 — cell stm32f4-spi, needle `F4SPI_DRAWN` + the host's MAX7219 model) | FULL (cell stm32f4-adc, needle `F4ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f4-pwm, needle `F4PWM_SET` + the host's LED model telemetry) | FULL (loopback — cell stm32f4-dac, needle `F4DAC_LOOP:` — the analog output read back on the ADC) | FULL (DMA2 M2M 16 words, TCIF0, LISR 0x18 — cell stm32f4-dma, needles `F407DMA_OK` + `F407DMA_LISR:18` + `F407DMA_SUM:65656`) | FULL (PB0=1/PB1=0 — cell stm32f4-gpio-rtc, needle `GPIOIN_READY` + the guest's own `PB0=…` / `PB1=…` levels) | FULL (DS1307 set/read over I2C1 — cell stm32f4-gpio-rtc, needle `RTC_NOW:` — the host's DS1307 clock reached the guest) | FULL (exact loopback ID 0x123, 8/8 bytes — cell stm32f4-can, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8`) | NO-GO (no controller on silicon — RM0090: classic CAN only) | FULL (I2S2 master-TX → shared PCM FIFO — cell stm32f4-i2s, needle `I2S_TX_OK` + `I2S_SUM:16120` + the runner's `SAI_CAP:16:16120`) | NO-GO (engine-side: SysTick->VAL is not a down-counter → micros() 1ms-quantized; patch delivered) | FULL (CDC echo — cell stm32f4-usb, needle `USB done` + the host sink's enumState/rxCount) | ABSENT (device-only model) | FULL (gateway DORA 2026-10-15 — cell stm32f4-eth-gateway, needle `=== DHCP SUCCESS ===`; the HTTP client is cell stm32f4-http-gateway → `hello-openhw`) | FULL (block5 exact — cell stm32f4-sdio, needle `SDIO_WRRD:PASS` — a 512-byte block write/readback against the bound card image) | FULL (raw+FS — cell stm32f4-sd, needle `SD_DONE` + the host's SD model; the FAT16 round-trip is cell stm32f4-sd-fs, needle `FS_DONE` + the guest's `hello sd world`) | FULL (scanout, exact pixels — 64x32, 2047 lit — cell stm32f4-ltdc, needle `LTDC_OK` + `LTDC_SUM:FC7F1F9E` + the host sink's litPixels:2047) | FULL (capture, DR sum exact — cell stm32f4-dcmi, needle `DCMI_OK` + `DCMI_SUM:178` + `DCMI_SRC:PASS 4x4`) | FULL (indirect+mmap agree; 256 words host-verified — cell stm32f4-qspi, needle `QSPI_OK` + `QSPI_MMAP:PASS 256`) | FULL (8080 burst, RDDID exact — cell stm32f4-fsmc, needle `FSMC read OK` + `FSMC_ID:9341`) | FULL (data path only — register stub + shared FIFO — cell stm32f4-sai, needle `SAI_TX_OK` + `SAI_SUM:16120` + the runner's `SAI_CAP:16:16120`; no full-duplex clocking yet) | NONE (engine has no MicroPython runtime; no F4 image in public/firmware; boards-registry lists only 'arduino-sketch' for the F4 boards; the F4 runner has no REPL inject path) | FULL (OLED+MAX7219 — OLED: stm32-i2c → `F4_OLED_READY` + the host's SSD1306 telemetry; MAX7219: stm32f4-spi → `F4SPI_DRAWN` + the host's MAX7219 model; no ILI9341-on-STM32 cell) |
| openhw-stm32f401 | FULL (cell stm32f4-sweep, needle `F4SWEEP_TICK` — the host read the guest's USART bytes on every F4 die) | FULL (OLED — cell stm32f4-periph-x, needle `OLEDI2C_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`) | FULL (MAX7219 — cell stm32f4-periph-x, needle `F4SPI_DRAWN` + the host's MAX7219 model) | FULL (cell stm32f4-periph-x, needle `F4ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f4-periph-x, needle `F4PWM_SET` + the host's LED model telemetry) | ABSENT (no such silicon — dac:false) | FULL (DMA2 stream 0 M2M, TCIF0 — cell stm32f4-dma, needles `F401DMA_OK` + `F401DMA_LISR:18` + `F401DMA_SUM:65656`) | FULL (cell stm32f4-gpio-rtc, needle `GPIOIN_READY` + the guest's own `PB0=…` / `PB1=…` levels) | FULL (cell stm32f4-gpio-rtc, needle `RTC_NOW:` — the host's DS1307 clock reached the guest) | ABSENT (can:[]) | NO-GO (no controller on silicon — RM0090: classic CAN only) | FULL (I2S2 → shared PCM FIFO — cell stm32f4-i2s, needle `I2S_TX_OK` + `I2S_SUM:16120` + the runner's `SAI_CAP:16:16120`) | NO-GO (engine-side: SysTick->VAL is a latch toggle, not a down-counter → micros() 1ms-quantised; patch delivered) | NONE (no e2e proof — the engine ships only the F407 CDC FIXEDBIN image, a per-die CDC image is needed) | ABSENT (device-only model) | ABSENT (no MAC) | FULL (cell stm32f4-store-x, needle `SDIO_WRRD:PASS` — a 512-byte block write/readback against the bound card image) | FULL (raw; FS NO-GO engine-side — cell stm32f4-store-x, needle `SD_DONE` + the host's SD model; the SdFat FS half of the same spec is the engine-side NO-GO (P_ERR init contradiction)) | ABSENT (no such silicon — engine CHIPS table ltdc:false, node_modules/stm32f4-emu/site/stm32f4.js:74) | ABSENT (no such silicon — dcmi:false, stm32f4.js:76) | ABSENT (no such silicon — qspi:false, stm32f4.js:78) | ABSENT (no such silicon — fsmc:false, stm32f4.js:77) | ABSENT (no such silicon — sai:[], stm32f4.js:75) | NONE (engine has no MicroPython runtime; no F4 image in public/firmware; boards-registry lists only 'arduino-sketch' for the F4 boards; the F4 runner has no REPL inject path) | FULL (OLED/MAX7219 — cell stm32f4-periph-x, needles `OLEDI2C_DRAWN` + `F4SPI_DRAWN` + the host's OLED/MAX7219 models) |
| openhw-stm32f411 | FULL (cell stm32f4-sweep, needle `F4SWEEP_TICK` — the host read the guest's USART bytes on every F4 die) | FULL (OLED — cell stm32f4-periph-x, needle `OLEDI2C_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`) | FULL (MAX7219 — cell stm32f4-periph-x, needle `F4SPI_DRAWN` + the host's MAX7219 model) | FULL (cell stm32f4-periph-x, needle `F4ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f4-periph-x, needle `F4PWM_SET` + the host's LED model telemetry) | ABSENT (no such silicon — dac:false) | FULL (DMA2 stream 0 M2M, TCIF0 — cell stm32f4-dma, needles `F411DMA_OK` + `F411DMA_LISR:18` + `F411DMA_SUM:65656`) | FULL (cell stm32f4-gpio-rtc, needle `GPIOIN_READY` + the guest's own `PB0=…` / `PB1=…` levels) | FULL (cell stm32f4-gpio-rtc, needle `RTC_NOW:` — the host's DS1307 clock reached the guest) | ABSENT (can:[]) | NO-GO (no controller on silicon — RM0090: classic CAN only) | FULL (I2S2 → shared PCM FIFO — cell stm32f4-i2s, needle `I2S_TX_OK` + `I2S_SUM:16120` + the runner's `SAI_CAP:16:16120`) | NO-GO (engine-side: SysTick->VAL is a latch toggle, not a down-counter → micros() 1ms-quantised; patch delivered) | NONE (no e2e proof — the engine ships only the F407 CDC FIXEDBIN image, a per-die CDC image is needed) | ABSENT (device-only model) | ABSENT (no MAC) | FULL (cell stm32f4-store-x, needle `SDIO_WRRD:PASS` — a 512-byte block write/readback against the bound card image) | FULL (raw; FS NO-GO engine-side — cell stm32f4-store-x, needle `SD_DONE` + the host's SD model; the SdFat FS half of the same spec is the engine-side NO-GO (P_ERR init contradiction)) | ABSENT (no such silicon — engine CHIPS table ltdc:false, node_modules/stm32f4-emu/site/stm32f4.js:83) | ABSENT (no such silicon — dcmi:false, stm32f4.js:85) | ABSENT (no such silicon — qspi:false, stm32f4.js:87) | ABSENT (no such silicon — fsmc:false, stm32f4.js:86) | ABSENT (no such silicon — sai:[], stm32f4.js:84) | NONE (engine has no MicroPython runtime; no F4 image in public/firmware; boards-registry lists only 'arduino-sketch' for the F4 boards; the F4 runner has no REPL inject path) | FULL (OLED/MAX7219 — cell stm32f4-periph-x, needles `OLEDI2C_DRAWN` + `F4SPI_DRAWN` + the host's OLED/MAX7219 models) |
| openhw-stm32f407ve | FULL (cell stm32f4-sweep, needle `F4SWEEP_TICK` — the host read the guest's USART bytes on every F4 die) | FULL (OLED — cell stm32f4-periph-x, needle `OLEDI2C_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`) | FULL (MAX7219 — cell stm32f4-periph-x, needle `F4SPI_DRAWN` + the host's MAX7219 model) | FULL (cell stm32f4-periph-x, needle `F4ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f4-periph-x, needle `F4PWM_SET` + the host's LED model telemetry) | FULL (loopback — cell stm32f4-store-x, needle `F407VEDAC_LOOP:` — the 0/2048/4095 analog staircase read back on the ADC) | FULL (DMA2 stream 0 M2M, TCIF0 — cell stm32f4-dma, needles `V407DMA_OK` + `V407DMA_LISR:18` + `V407DMA_SUM:65656`) | FULL (cell stm32f4-gpio-rtc, needle `GPIOIN_READY` + the guest's own `PB0=…` / `PB1=…` levels) | FULL (cell stm32f4-gpio-rtc, needle `RTC_NOW:` — the host's DS1307 clock reached the guest) | FULL (exact loopback — cell stm32f4-can-x, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8`) | NO-GO (no controller on silicon — RM0090: classic CAN only) | FULL (I2S2 → shared PCM FIFO — cell stm32f4-i2s, needle `I2S_TX_OK` + `I2S_SUM:16120` + the runner's `SAI_CAP:16:16120`) | NO-GO (engine-side: SysTick->VAL is a latch toggle, not a down-counter → micros() 1ms-quantised; patch delivered) | FULL (CDC echo — cell stm32f4-usb-ve, needle `USB done` + the host sink's enumState/rxCount) | ABSENT (device-only model) | FULL (gateway DORA 2026-10-15, same runner path as F407 — cell stm32f4-eth-gateway-ve, needle `=== DHCP SUCCESS ===`) | FULL (cell stm32f4-store-x, needle `SDIO_WRRD:PASS` — a 512-byte block write/readback against the bound card image) | FULL (raw; FS NO-GO engine-side — cell stm32f4-store-x, needle `SD_DONE` + the host's SD model; the SdFat FS half of the same spec is the engine-side NO-GO (P_ERR init contradiction)) | FULL (scanout, exact pixels — 64x32, 2047 lit; LTDC_SUM:FC7F1F9E — cell stm32f4-ltdc, needle `LTDC_OK` + the host sink's litPixels:2047) | FULL (capture, DR sum exact — DCMI_SUM:178 — cell stm32f4-dcmi, needle `DCMI_OK` + `DCMI_SRC:PASS 4x4`) | FULL (indirect+mmap agree; 256 words host-verified — QSPI_MMAP:PASS 256 — cell stm32f4-qspi, needle `QSPI_OK`) | FULL (8080 burst, RDDID exact — FSMC_ID:9341 — cell stm32f4-fsmc, needle `FSMC read OK`) | FULL (data path only — register stub + shared FIFO; SAI_CAP:16:16120 — cell stm32f4-sai, needle `SAI_TX_OK` + `SAI_SUM:16120`) | NONE (engine has no MicroPython runtime; no F4 image in public/firmware; boards-registry lists only 'arduino-sketch' for the F4 boards; the F4 runner has no REPL inject path) | FULL (OLED/MAX7219 — cell stm32f4-periph-x, needles `OLEDI2C_DRAWN` + `F4SPI_DRAWN` + the host's OLED/MAX7219 models) |
| openhw-stm32f429 | FULL (cell stm32f4-sweep, needle `F4SWEEP_TICK` — the host read the guest's USART bytes on every F4 die) | FULL (OLED — cell stm32f4-429-periph, needle `F429OLED_DRAWN` + the host's SSD1306 model telemetry `vramFillPercent`; the sibling cell stm32f4-periph-x → `OLEDI2C_DRAWN` covers it too) | FULL (MAX7219 — cell stm32f4-429-periph, needle `F429SPI_DRAWN` + the host's MAX7219 model) | FULL (cell stm32f4-periph-x, needle `F4ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell stm32f4-periph-x, needle `F4PWM_SET` + the host's LED model telemetry) | FULL (loopback — cell stm32f4-429-periph, needle `F429DAC_LOOP:` — the analog output read back on the ADC) | FULL (DMA2 stream 0 M2M, TCIF0 — cell stm32f4-dma, needles `F429DMA_OK` + `F429DMA_LISR:18` + `F429DMA_SUM:65656`; DMA2D gate still unused) | FULL (cell stm32f4-gpio-rtc, needle `GPIOIN_READY` + the guest's own `PB0=…` / `PB1=…` levels) | FULL (cell stm32f4-gpio-rtc, needle `RTC_NOW:` — the host's DS1307 clock reached the guest) | FULL (exact loopback — cell stm32f4-can-x, needle `CAN_LOOP` + the guest's `CAN_LOOP TX:1 RX:1 ID:123 DLC:8`) | NO-GO (no controller on silicon — RM0090: classic CAN only) | FULL (I2S2 → shared PCM FIFO — cell stm32f4-i2s, needle `I2S_TX_OK` + `I2S_SUM:16120` + the runner's `SAI_CAP:16:16120`) | NO-GO (engine-side: SysTick->VAL is not a down-counter → micros() 1ms-quantized; patch delivered) | NONE (no e2e proof — the engine ships only the F407 CDC FIXEDBIN image, a per-die CDC image is needed) | ABSENT (device-only model) | FULL (gateway DORA 2026-10-15, same runner path as F407 — cell stm32f4-eth-gateway-429, needle `=== DHCP SUCCESS ===`) | FULL (cell stm32f4-store-x, needle `SDIO_WRRD:PASS` — a 512-byte block write/readback against the bound card image) | FULL (raw; FS NO-GO engine-side — cell stm32f4-store-x, needle `SD_DONE` + the host's SD model; the SdFat FS half of the same spec is the engine-side NO-GO (P_ERR init contradiction)) | FULL (scanout, exact pixels — cell stm32f4-ltdc, needle `LTDC_OK` + `LTDC_SUM:FC7F1F9E` + the host sink's litPixels:2047) | FULL (capture, DR sum exact — cell stm32f4-dcmi, needle `DCMI_OK` + `DCMI_SUM:178` + `DCMI_SRC:PASS 4x4`) | FULL (indirect+mmap agree; 256 words host-verified — the F429 DOES have QUADSPI silicon, engine CHIPS table qspi:true — cell stm32f4-qspi, needle `QSPI_OK` + `QSPI_MMAP:PASS 256`) | FULL (8080 burst, RDDID exact — cell stm32f4-fsmc, needle `FSMC read OK` + `FSMC_ID:9341`) | FULL (data path only — register stub + shared FIFO; SAI_CAP:16:16120 — cell stm32f4-sai, needle `SAI_TX_OK` + `SAI_SUM:16120` — same cell as F407/F407VE) | NONE (engine has no MicroPython runtime; no F4 image in public/firmware; boards-registry lists only 'arduino-sketch' for the F4 boards; the F4 runner has no REPL inject path) | FULL (OLED/MAX7219; LTDC proven — OLED: stm32f4-429-periph → `F429OLED_DRAWN`; MAX7219: → `F429SPI_DRAWN`; both + the host's device models) |

Specs: stm32f4-sdio, stm32f4-ltdc, stm32f4-usb, stm32f4-dcmi, stm32f4-qspi,
stm32f4-fsmc, stm32f4-sai, stm32f4-dac, stm32f4-adc, stm32f4-pwm, stm32f4-spi,
stm32f4-sd, stm32f4-sd-fs, stm32f4-sweep, multi-board-uart,
stm32f4-dcmi, stm32f4-qspi, stm32f4-fsmc, stm32f4-sai, stm32f4-can(+x),
stm32f4-429-periph, stm32f4-periph-x, stm32f4-store-x, stm32f4-display-x,
stm32f4-gpio-rtc, stm32f4-crc-rng-x, stm32f4-1wire, stm32f4-usb-ve,
stm32f4-can(+x), stm32f4-429-periph, stm32f4-periph-x, stm32f4-store-x (VE DAC),
stm32f4-sys (IWDG arm/reload/fire, EXTI-SWIER, RTC_BKP0R, HASH SHA-256/SHA-1
digests — 15 cells over F407/407VE/429), stm32f4-clock (tickMHz:24 divider
armed + guest millis advance in delay(2000) quanta),
stm32f4-dma (DMA2 stream 0 M2M 16 words, TCIF0 on all five chips),
stm32f4-i2s (I2S2 master-TX into the shared PCM FIFO on all five chips),
stm32f4-ltdc/-dcmi/-qspi/-fsmc/-sai (F429 + F407 + F407VE in one cell each —
15 cells green 2026-10-22: LTDC_SUM:FC7F1F9E, DCMI_SUM:178,
QSPI_MMAP:PASS 256, FSMC_ID:9341, SAI_CAP:16:16120; the F407VE row of the
table was NONE until this run),
stm32f4-sysblocks (lane/f4-cov2 2026-10-22 — CRC_DR of 3 words =
F4CRC_HEX:FB5C7298 / F4CRC_DEC:4217139864 on the 4 crc:true dice; WWDG
countdown + EWIF + watchdog reset + reset-cause proof; PWR CR readback +
F4PWR_MODE:2 + WFI sleep/wake + WUF; RCC source lock + SYSCLK switch + SWS
mirror + prescalers + bus gates; DBGMCU IDCODE/CR + DWT gating rule + ITM
stimulus),
stm32f4-rng (lane/f4-cov2 2026-10-22 — the model's DRDY is RNG_SR bit 6,
not bit 0; RNG_DR yields distinct nonzero words on F407/F407VE/F429),
stm32f4-cryp (lane/f4-cov2 2026-10-22 — AES-128 ECB vs the FIPS-197
published vector: CRYP is not NONE),
stm32f4-inputs (4/4, 2026-11-03 — same four cells on the Disco: pushbutton
`BTN:` 1→0→1, slide switch MID-RUN `SWI:` 1→0→1, keypad `KEY:11`, joystick
both axes. Board gotcha: this board's `Serial` is USART2 on **PA2/PA3**, so
the switch cell uses PC0 — PA2 is firmware-driven TX and can never follow a
switch. Shares the F1 ARM input path (DC netlist solve + boot pre-poll + IDR
mirror, see the STM32F1 note above); the F4 IDR mirror derives its address
from the wire-only net map pin (`0x40020010 + (port-65)*0x400`).
F4 sibling NO-GOs (engine-side, specs left failing): SdFat FS (P_ERR init
contradiction), ILI9341 (tap death on 120ms+ delays),
DHT22 / 1-Wire (SysTick->VAL modelled as a latch toggle, not a down-counter
→ the STM32duino `micros()` is 1ms-quantised → 26us/70us slots undecodable;
patch + write-up in patches/f4-systick-val-downcounter.patch and
patches/README-f4-systick-val.md). The old "RNG (DRDY never sets)" NO-GO was
a CELL bug (the cell polled the RNG-enabled echo, bit 0, instead of the
model's data-ready bit 6) — RNG is FULL now; the engine still owes the
silicon bit map (RM0090 §22.3.3: DRDY = bit 4, SECS = bit 3; the model uses
bit 6 / bit 5).
F407 cell-bug fixes 2026-10-20 (lane/f4-cov — the two "engine gaps" that
were actually cell bugs): DMA polled LISR bit 5 (reserved) instead of bit 4
(TCIF0) so every board timed out; I2S wrote SPI_I2SCFGR bit 10 (CKPOL)
instead of bit 0 (I2SMOD) so the SPI model never entered I2S mode and the
PCM FIFO stayed empty. Both are fixed in the cells, no engine change.
F407 coverage notes (2026-10-20, lane/f4-cov): the five display/audio cells
(LTDC/DCMI/QSPI/FSMC/SAI) needed NO F407-specific fix — the register maps
are identical on F407 and F429 (LTDC1 0x40016800, DCMI 0x50050000, QUADSPI
0xA0001000 + mmap 0x90000000, FSMC 0xA0000000, SAI1 0x40015800) and the
only board difference is the Arduino core's Serial port (Disco F407 =
USART2, Disco F429 = USART1), which the runner's per-board uartAddr
handles. MicroPython on F4 stays NONE: stm32f4-emu boots
Arduino/STM32duino images only (no MicroPython runtime, no REPL), there is
no F4 MicroPython image in public/firmware, and the F4 runner has no
`micropython-script` firmware path (boards-registry lists it for Pico/ESP32
only) — an upstream STM32F4DISC MicroPython image plus a runner REPL
inject would be needed, and its microsecond sleeps hit the same
SysTick->VAL gap as the DHT22 cell.

## AVR (survey-verified 2026-10-09; re-swept 2026-10-20 — every cell re-checked against the spec that proves it)

**Engine bytes:** the pure-JS npm engine `avr8js` 0.21.0 (`node_modules/avr8js`; integrity pinned by `package-lock.json`) — no wasm pair, no owner build, so `check:engine-bytes` reports **N/A** for this family. (`rp2040js` is still listed in `vite.config.js`'s optimizeDeps but is **not installed** — the Pico family runs on the `pico-emu` wasm engine, never on rp2040js.) Refresh: bump `avr8js` in `package.json` + `package-lock.json`, then re-run the AVR cells.

| Board | UART | SoftSerial | I2C | SPI | ADC | PWM | DAC | DMA | GPIO-in | RTC | EEPROM | CAN-2.0 | CAN-FD (MCP2518FD) | I2S | 1-Wire/DHT | IR | USB-DEV | ETH | SD-SPI | Modbus | Display-ext |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openhw-arduino-uno | FULL (TX seen by the host — avr-control → `CTRL_ALIVE`; multi-board-uart → `HELLO_UNO1`; no AVR UART-RX cell, see family note) | PARTIAL (TX only — avr-softserial-tx → `SS_TX_HELLO`; RX is parked: the runner's RX decoder samples the **TX** pin's level (avr-runner.ts:907-911) and never the injected RX line) | FULL (i2c-ack-disc → `I2C_READY` + `endTransmission` status 0x27; protocol-transactions → `LCD_READY` — the host's LCD2004 model received the text) | FULL (spi-delivery-disc → `SPI_READY` + `LB_READY` (MOSI→MISO loopback 0x9F) and the MFRC522 `VersionReg` = 0x92; protocol-transactions → `RFID_READY`) | FULL (board-input → `ADC_READY`: the host's pot value reached the guest exactly) | FULL (cell peripherals, needle `ACT_READY` — the host's servo model decoded the 90° duty the guest wrote with `analogWrite`) | ABSENT (no DAC in the ATmega328P) | ABSENT (no DMA controller in the ATmega328P) | FULL (board-input → `IN_READY`: the host's slide-switch level reached the guest; peripherals → pushbutton / PIR / keypad cells, DOM → `digitalRead`) | FULL (cluster-d → `RTC_READY`: the host's DS1307 ticked wall-clock seconds over raw Wire) | FULL (avr-eeprom → `EE_RB:` — byte-exact AB/CD readback) | ABSENT (no CAN controller in the AVR; the only CAN path is the external MCP2518FD bridge over SPI) | FULL (avr-mcp2518fd → `CANFD_LOOPBACK_OK`: the host's MCP2518FD model looped the frame back) | FULL (bit-banged — the AVR has **no** I2S peripheral; avr-i2s → `I2S_FRAMES_SENT` and the host's MAX98357 counted the decoded frames; peripherals → `MIC_READY`) | FULL (avr-dht22 → `DHT_READ`; peripherals → the DS18B20 (DallasTemperature) + DHT-22 cells) | PARTIAL (raw NEC-style mark/space envelope, **no 38 kHz carrier** — avr-softproto → `IR_DECODED ADDR=0x00 CMD=0x16`; the spec names the parked carrier path) | ABSENT (no USB device hardware on the ATmega328P — the Uno's USB is a serial bridge, not a USB peripheral) | ABSENT (no Ethernet MAC in the ATmega328P) | FULL (cell peripherals, needle `SD_READY` — the host's SD model took the card image) | FULL (avr-modbus → `MB_OK_43981_12345`: two Unos, master ↔ slave over SoftwareSerial, exact register values) | FULL (display-verify → `TFT_READY` / `OLED_READY`; peripherals → MAX7219 `MX_READY`, Nokia `NLSF_READY`, ePaper `EP_READY`, LCD1602 `LC_READY`, 7-seg `SEG_READY`, ILI9341-touch `TFT2_READY`, NeoPixel `NEO_READY`/`NEO2_READY`, TM1637 `TM_READY`) |
| openhw-arduino-mega | FULL (avr-mega-nano → `UART_MEGA_TX` — the host saw the byte and the LED latch `HOLD_HIGH`) | PARTIAL (TX only — avr-mega-periph → `MEGA_SS_HELLO`; same parked RX as the Uno) | FULL (avr-mega-periph → `MEGA_OLED_DRAWN` on the Mega-wired bus 20/21 — the host's OLED model got the pixels) | FULL (avr-mega-periph → `MEGA_SPI_DRAWN` on 51/50/52) | FULL (avr-mega-periph → `MEGA_ADC_VAL:` — the host's pot value, exact) | FULL (avr-mega-periph → `MEGA_PWM_SET` + the LED telemetry) | ABSENT (no DAC in the ATmega2560) | ABSENT (no DMA controller in the ATmega2560) | FULL (avr-mega-periph → `MEGA_IN_READY`; board-family-sweep → `HOLD_HIGH` latch-out) | FULL (avr-mega-periph → `MEGA_RTC_READY`) | FULL (avr-mega-periph → `MEGA_EE_RB:` — the 4 KB mega backend) | ABSENT (no CAN controller in the ATmega2560) | FULL (avr-mega-periph → `MEGA_CANFD_LOOPBACK_OK`) | FULL (bit-banged — avr-mega-periph → `MEGA_I2S_SENT` + the host's MAX98357 frame count) | FULL (avr-mega-periph → `MEGA_DHT_T:`) | PARTIAL (raw NEC-style envelope, no 38 kHz carrier — avr-mega-periph → `MEGA_IR_DECODED`; the same 1 ms-bit raw frame as the Uno) | ABSENT (no USB device hardware on the ATmega2560) | ABSENT (no Ethernet MAC in the ATmega2560) | FULL (avr-mega-periph → `MEGA_SD_READY`) | FULL (avr-mega-periph → `MB_OK_43981_12345`: the Mega is the Modbus **master**, the slave is an Uno) | FULL (avr-mega-periph → `MEGA_OLED_DRAWN` — the host's OLED model shows the text; no Mega-specific SPI-display cell) |
| openhw-arduino-nano | FULL (avr-mega-nano → `UART_NANO_TX` + the LED latch `HOLD_HIGH`) | PARTIAL (TX only — avr-nano-periph → `NANO_SS_HELLO`; same parked RX as the Uno) | FULL (avr-nano-periph → `NANO_OLED_DRAWN`) | FULL (avr-nano-periph → `NANO_SPI_DRAWN`) | FULL (avr-nano-periph → `NANO_ADC_VAL:` — exact) | FULL (avr-nano-periph → `NANO_PWM_SET` + the LED telemetry) | ABSENT (no DAC in the ATmega328P-class Nano) | ABSENT (no DMA controller in the ATmega328P-class Nano) | FULL (avr-nano-periph → `NANO_IN_READY`; board-family-sweep → `HOLD_HIGH` latch-out) | FULL (avr-nano-periph → `NANO_RTC_READY`) | FULL (avr-nano-periph → `NANO_EE_RB:`) | ABSENT (no CAN controller in the ATmega328P-class Nano) | FULL (avr-nano-periph → `NANO_CANFD_LOOPBACK_OK`) | FULL (bit-banged — avr-nano-periph → `NANO_I2S_SENT` + the host's MAX98357 frame count) | FULL (avr-nano-periph → `NANO_DHT_T:`) | PARTIAL (raw NEC-style envelope, no 38 kHz carrier — avr-nano-periph → `NANO_IR_DECODED`) | ABSENT (no USB device hardware on the ATmega328P-class Nano) | ABSENT (no Ethernet MAC in the ATmega328P-class Nano) | FULL (avr-nano-periph → `NANO_SD_READY`) | FULL (avr-nano-periph → `MB_OK_43981_12345`: the Nano is the Modbus **master**, the slave is an Uno) | FULL (avr-nano-periph → `NANO_OLED_DRAWN`; no Nano-specific SPI-display cell) |
| openhw-attiny85 | PARTIAL (**no UART cell** — the ATtiny85 has no USART; the backend has no native attiny toolchain, so every tiny firmware is Uno-compiled and runs the substitution path: generic avr8js CPU + PORTB + ATtinyTimer1, USART/TWI/SPI/ADC staying Uno-class stand-ins (avr-runner.ts:186-203, avr-tiny-honest.spec.js:6-13)) | PARTIAL (TX only — avr-tiny-honest → `TINY_SS_HELLO` over the routed PB2/PB3 → P1/P2) | PARTIAL (Uno-class TWI stand-in over **virtual** A4/A5 (no P-route exists) — avr-tiny-honest → `TINY_OLED_DRAWN`; native USI I2C is NO-GO: AVRUSI is unwired and there is no attiny FQBN) | PARTIAL (Uno-class SPI model on the routed P1/P0/P3 nets — avr-tiny-honest → `TINY_SPI_DRAWN`; native USI SPI is NO-GO, same reason) | PARTIAL (Uno-class ADC stand-in over virtual A0 — avr-tiny-honest → `TINY_ADC_VAL:`; the real ATtiny85 ADC needs a native FQBN) | FULL (avr-tiny-honest → `TINY_PWM_SET` — a real ATtiny85 Timer1 PWM on P1, P-routed) | ABSENT (no DAC in the ATtiny85) | ABSENT (no DMA controller in the ATtiny85) | FULL (avr-tiny-honest → `TINY_IN_READY` — the host's switch reached P2) | PARTIAL (Uno-class TWI stand-in over virtual A4/A5 — avr-tiny-honest → `TINY_RTC_READY`) | FULL (avr-tiny-honest → `TINY_EE_RB:` — the 512-byte ATtiny85 EEPROM backend) | NONE (no cell — the MCP2518FD bridge cell runs on the Uno/Mega/Nano; the ATtiny85 has no SPI bus to the bridge) | NONE (no cell — same reason as CAN-2.0) | FULL (bit-banged — avr-tiny-honest → `TINY_I2S_SENT` + the host's MAX98357 `totalFrameCount` > 0) | FULL (avr-tiny-honest → `TINY_DHT_T:` — bit-banged on the routed P2) | PARTIAL (raw NEC-style envelope, no 38 kHz carrier — avr-tiny-honest → `TINY_IR_DECODED`) | ABSENT (no USB device hardware on the ATtiny85) | ABSENT (no Ethernet MAC in the ATtiny85) | PARTIAL (Uno-class SPI stand-in — avr-tiny-honest → `TINY_SD_READY`) | NO-GO (the ATtiny85 has **no USART**, so a Modbus RTU/ASCII master cannot exist; the cell would need a software UART) | PARTIAL (stand-in OLED `TINY_OLED_DRAWN` + stand-in MAX7219 `TINY_SPI_DRAWN`; no other display cell on this board) |

AVR family notes (2026-10-20):

- **UART is TX-proven only.** `FULL` in the UART column means the host
  received the guest's byte. No AVR cell injects a byte into the USART RX
  (the runner's USART RX path is not exercised by any AVR spec) — the same
  convention the STM32F1 section uses, stated here once for the family.
- **SoftSerial is TX-proven only on all four boards.** The runner *has* a
  software-serial RX decoder, but its sample source is the **TX** pin
  (`observeSoftSerialTx` → `state.lastLevel`, avr-runner.ts:907-911) while
  the RX line (`setSoftSerialRxLevel`, avr-runner.ts:863) is only driven HIGH
  once at init (avr-runner.ts:608). A host-injected byte on the RX pin is
  therefore never sampled — that is the "RX echo stays parked (EXTI triage)"
  note in avr-softserial-tx.spec.js:6. Until the decoder samples the RX
  pin, every AVR SoftSerial cell is PARTIAL.
- **IR is an envelope cell, not a 38 kHz NEC cell.** All four boards decode a
  raw mark/space frame looped back D3→D2 (1 ms bit). The IRremote carrier
  path is parked: the carrier would appear raw on the loopback wire and its
  26 µs half-period cannot survive emulation timing (avr-softproto.spec.js:9-12).
- **I2S on AVR is bit-banged**, not a peripheral: the runner's edge decoder
  feeds the device model (`avr-i2s.spec.js:3-5`). The proof is the host
  model's frame count, not a guest print.
- **The ATtiny85 row is an honest-substitution row.** Real ATtiny85 silicon
  has no USART and no TWI/SPI hardware (only USI), and the backend has no
  attiny toolchain: every tiny firmware is Uno-compiled and runs on the
  Uno-class models over the real P-net (P0-P5 *are* Arduino digital 0-5 —
  `src/worker/signal/electrical.ts:42-45`; PB2/PB3 carry SoftSerial 10/11;
  SPI 11/12/13 route to P3/P1/P0). Cells that need native USI/ADC prove the
  runner plumbing, **not** native silicon — so they are PARTIAL, never FULL
  (avr-tiny-honest.spec.js:6-25).
- **CAN-FD is an external bridge.** The MCP2518FD is a SPI-attached
  controller; the AVR has no CAN controller of its own, which is why the
  CAN-2.0 column is ABSENT while CAN-FD is FULL.
- **Watchdog / EXTI / timers** live in the system & crypto table below.

Specs: avr-eeprom, avr-i2s, avr-inmp441, avr-dht22, avr-mcp2518fd, avr-modbus,
avr-softserial-tx, avr-softproto, avr-control, board-input, board-family-sweep,
cluster-d, peripherals, protocol-transactions, display-verify, human-senses,
spi-delivery-disc, i2c-ack-disc, avr-mega-nano, avr-mega-periph, avr-nano-periph,
avr-tiny-honest, avr-wdt, multi-board-uart (the Uno is in the cross-family UART
sweep), known-gaps (the 8051 HIGH-float gap is asserted there, not silently).

## Pico (survey-verified 2026-10-09; W/ETH share the base die)

**Engine bytes:** repo-pinned `src/engines/pico-emu/` — glue `6db7199b` + wasm `c52436a0`, **ONE matched pair**, byte-equal to the owner's `rp2350/Pico-emu/web` build of 2026-11-29 (guest GATT DB bridge + browser room-GATT uplink fix; RP2350 SIO GPIO map fix for RV32 GPIO-out + jsmirror read maps + implicit START + additive SDD attach + HC-SR04 IT-ordering fix + effective-pad edge recording on OE transitions for the e-Paper class of silent-pad components). The retired `picoemu-fork` snapshot is no longer imported; every Pico run loads this pair. Dev uses the owner folder when it exists, while CI/build use this committed snapshot. Refresh recipe: `src/engines/pico-emu/README.md`.

| Board | UART | I2C | SPI | ADC | PWM | PIO | DMA | MicroPython | DAC | USB-DEV | 1-Wire | I2S | CAN-2.0 | CAN-FD | RTC | GPIO-in | EEPROM | SD | IR | Camera | Display-ext |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openhw-pico (+W/+ETH) | FULL (cell pico-uart-sweep, needle `PICOSWEEP_TICK` — the host read the guest's USART bytes on all six Pico variants: pico / pico-w / pico-eth / pico-2 / pico-2-w / pico-2-eth) | FULL (OLED+LCD — cell pico-i2c, needles `PICO_OLED_READY` + `PICO_LCD_READY2` — the host's SSD1306 and LCD2004 models received the frames; **sensor READS are green (2026-11-06)**: cells i2c/mpu6050, bmp180, ds1307-rtc, adxl345, ili9341-touch on both boards — the engine's jsmirror now serves each model's register image through `picoemu_jsmirror_set_map`; storage reads remain blocked by CS — see (b)) | FULL (MAX7219+595 — cell pico-spi, needle `PICO_SPI_DRAWN` (the host's MAX7219 model); the 74HC595 cell pico-595 → `PSR_LATCHED`) | FULL (cell pico-adc, needle `PICOADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell pico-pwm, needle `PICOPWM_SET` + the host's LED model telemetry) | FULL (WS2812 3px — cell pico-pio, needle `PICO_PIO_TICK` + the host's NeoPixel telemetry activePixels:3 / totalPixels:3 / liveOop [16711680, 65280, 255] = R,G,B) | FULL (64B exact — cell pico-dma, needle `DMA_CMP:` — 64 B mem-to-mem, byte-exact) | FULL (I2C — cell pico-mp-i2c, needle `MP_TICK` — the MicroPython image's I2C transaction reached the host's OLED model) | ABSENT (no DAC peripheral in the RP2040 die) | FULL 2026-10-20 (USB CDC loopback: host byte "P" → CDC OUT → guest echo "USBCDC_ECHO:P"; `openhw-usb-device` sink enumState=active rxCount=3 — cell pico-usb) | NONE (no cell yet — the IN-latch inject now works: the runner reaches `gpio_set_input_pin` through the engine's devtools script path, patches/pico-in-latch-inject.md delivers the clean export) | NONE (engine-side: the PIO-based path needs a BCLK/LRC/DIN observe tap the engine does not expose) | ABSENT (no CAN silicon) | ABSENT (no CAN controller in the RP2040 — CAN is external MCP2518-type silicon) | ABSENT (no RTC silicon) | FULL 2026-10-20 (cell pico-gpio-in: `PICO_IN_LEVEL:0:1` — the guest reads GP13 LOW (GND-wired) and GP14 HIGH (3V3-wired); the LOW half is the stuck-at-1 discriminator) | FULL 2026-10-20 (PICO_EE_RB:ABCD + PICO_NVS_RB:1234 — flash-emul readback; cell pico-periph) | NONE (engine-side, MEASURED at runtime 2026-10-20: the ARM path never reports CS to the SPI device, so the SD model's `cs_active` stays 0 and every response is 0xFF — 60 MOSI bytes seen by the engine's SPI mirror, 0 CS events; patch patches/pico-sd-cs-watch.patch delivered and verified) | NONE (no cell yet — same IN-latch route now available) | ABSENT (RP2040/RP2350 have no DCMI) | FULL (OLED/LCD/MAX7219 — OLED+LCD: cell pico-i2c → `PICO_OLED_READY` / `PICO_LCD_READY2`; MAX7219: cell pico-spi → `PICO_SPI_DRAWN`; all three observed on the host's device models. 2026-11-05 sweep adds Nokia 5110 (fill 100%) and ILI9341 (256-pixel RAMWR)) |
| openhw-pico-2 (+W/+ETH, M33) | FULL (cell pico-uart-sweep, needle `PICOSWEEP_TICK` — the same six-variant sweep covers openhw-pico-2 and its W/ETH variants) | FULL (OLED — cell pico2, needle `PICO2_OLED_READY` — the host's SSD1306 model received the frame; the MicroPython I2C cell pico2-mp-i2c → `MP2_TICK`; **sensor READS are green (2026-11-06)**: the same five I2C cells pass on Pico 2 (MPU6050, BMP180, DS1307, ADXL345, FT6206 touch) through the engine's jsmirror register image; storage reads remain blocked — see (b)) | FULL (cell pico2-spi, needle `P2SPI_DRAWN` — the host's MAX7219 model showed the digits) | FULL (cell pico2-adc, needle `P2ADC_VAL:` — the host's pot value reached the guest exactly) | FULL (cell pico2-pwm, needle `P2PWM_SET` + the host's LED model telemetry) | FULL 2026-10-20 (PICO2_PIO_SHOWN; neopixel telemetry activePixels:3 totalPixels:3, liveOop pixels [16711680, 65280, 255] = R,G,B — cell pico2-pio-dma) | FULL 2026-10-20 (PICO2_DMA_CMP:PASS CK:80 — 64 B mem-to-mem, byte-exact — cell pico2-pio-dma) | FULL (I2C — cell pico2-mp-i2c, needle `MP2_TICK` — the MicroPython image's I2C transaction reached the host's OLED model) | ABSENT (no DAC peripheral in the RP2350 die) | FULL 2026-10-20 (USB CDC loopback: USBCDC_ECHO:P; sink enumState=active rxCount=1 — cell pico-usb) | NONE (no cell yet — the IN-latch inject now works, patches/pico-in-latch-inject.md) | NONE (engine-side: PIO-based path needs an observe tap) | ABSENT (no CAN controller in the RP2350 — CAN is external MCP2518-type silicon) | ABSENT (no CAN controller in the RP2350 — CAN is external MCP2518-type silicon) | ABSENT (no RTC silicon in the RP2350 — the chip only stamps a timestamp) | FULL 2026-10-20 (cell pico-gpio-in: `PICO2_IN_LEVEL:0:1` — GP13 LOW / GP14 HIGH observed by the guest) | FULL 2026-10-20 (PICO2_EE_RB:ABCD + PICO2_NVS_RB:1234 — flash-emul readback; cell pico2-periph) | NONE (engine-side, MEASURED at runtime 2026-10-20: no SPI CS edge on the ARM path → the SD model answers 0xFF forever; patch patches/pico-sd-cs-watch.patch delivered and verified) | NONE (no cell yet — same IN-latch route now available) | ABSENT (no DCMI) | FULL (OLED — cell pico2, needle `PICO2_OLED_READY` + the host's SSD1306 model; the SPI display is pico2-spi → `P2SPI_DRAWN`; 2026-11-05 sweep adds Nokia 5110 (fill 100%) and ILI9341 (256-pixel RAMWR)) |
| openhw-pico-2 (RV32) | FULL 2026-10-20 (cell pico2-rv32-arduino: a REAL arduino-pico RISC-V sketch (`rp2040:rp2040:rpipico2:arch=riscv`, the backend compiles it) boots on the Hazard3 arch and prints `RV32_UART:OK` — the old "Arduino RV32 blocked upstream" was stale; the toolchain is NOT blocked: arduino-cli core rp2040:rp2040 6.0.0 ships the RISC-V menu + toolchain `rp2040:pqt-gcc-riscv 5.0.0-9576866`, so the sketch compiles locally too) — RE-MEASURED 2026-10-22 headless: the guest's UART0 bytes reach the host (patches/probe-pico2-rv32.mjs) | NONE (no cell yet: the arduino-pico RISC-V port compiles `Wire`, but the headless probe measured `RVPROBE:I2C:4` (Wire.endTransmission() = 4, no ACK) with no device attached — the I2C column needs a real I2C device in the e2e harness; NOT closable headlessly) | NONE (engine-side, MEASURED 2026-10-22 headless: the SPI DATA path works on the RV32 — the engine's own SPI mirror saw the MOSI byte `5a` — but the engine never reports CS to the SPI device (`spi_device_cs()` is called only from the ETH paths, src/rp2350_rv/rv_membus.c:451/459/480/488), so a CS'd device never sees the chip-select; and the guest cannot even toggle CS because the RV32 GPIO-out is dead (see the GPIO-in cell). Two engine asks: patches/pico-rp2350-sio-gpio-map.patch (delivered + VERIFIED) and an RV32 CS watch) | PARTIAL 2026-10-20 (the guest's analogRead tracks the injected pot voltage — `RV32_ADC:512:102` for a 50%/10% pair, i.e. the 5:1 ratio holds — but the RV32 path returns the 12-bit code >> 2, so the absolute value is 4× low vs the ARM path; engine-side, file:line in HANDOVER-LANE-pico-cov2.md) — RE-MEASURED 2026-10-22 headless with the same numbers (patches/probe-pico2-rv32.mjs, adc_set ch0=2048/ch1=410) | NONE (engine-side: `analogWrite()` crashes the RV32 guest — the PC jumps into SRAM (0x20000686) and the guest stops; no PWM readback. The RV32 SIO map fix (patches/pico-rp2350-sio-gpio-map.patch) changes the GPIO register map, not the PWM slice — the crash is still open) | ABSENT (the RP2350 has PIO silicon, but the engine's RV32 core exposes no port/PIO model to a RISC-V guest — the same engine gap as the GPIO row) | NONE (the arduino-pico RISC-V port has no DMA API — `dma_channel_transfer_size` does not exist for that core, so the DMA column needs the engine's fixed RV32 image) | ABSENT (no MicroPython runtime on the Hazard3/RV32 path in this repo — the row runs an Arduino RISC-V sketch or the fixed proof image, not a MicroPython build) | ABSENT (no DAC peripheral in the RP2350 die) | NONE (no cell on the RV32 path — the USB CDC cell pico-usb covers the ARM cores (M0+ and M33) only; the engine's RV32 core has no USB device model) | ABSENT (no GPIO model) | ABSENT (the Pico engine has no I2S peripheral and no PIO observe tap — engine-side, the same gap as the ARM rows) | ABSENT (no CAN controller in the RP2350 — CAN is external MCP2518-type silicon) | ABSENT (no CAN controller in the RP2350 — CAN is external MCP2518-type silicon) | ABSENT (no RTC silicon in the RP2350 — the chip only stamps a timestamp) | NONE (engine-side on the repo bytes, MEASURED 2026-10-22 headless: the RV32 GPIO-OUT is dead — `digitalWrite(15,HIGH)` leaves the engine's OUT latch at 0 and the guest reads 0 back, because RP2350 INTERLEAVES the SIO GPIO registers (silicon OUT_SET=0x18/OUT_CLR=0x20/OE=0x30/OE_SET=0x38) while the engine implements the RP2040 map for both chips (include/gpio.h:30-39); the M33 escapes it (the pico-sdk drives the ARM GPIO coprocessor, engine src/thumb32.c:1564) but the RISC-V core has none (pico-sdk gpio_coproc.h:11-14 "#error ... not available on RISC-V"), so every RV32 GPIO write lands on the wrong register. PATCH patches/pico-rp2350-sio-gpio-map.patch DELIVERED + VERIFIED in a patched build: the guest readback 0 → 1 and the engine OUT latch 0x0 → 0x28000, with the M0+/M33 byte-identical before/after) | ABSENT (the flash-emul EEPROM/NVS backend is reached through the ARM flash path — the engine's RV32 core has no flash model, so there is nothing a RV32 guest could read back) | NONE (engine-side: the SD model answers only while the SPI device's `cs_active` is set, and the RV32 path reports CS only for the ETH boards (src/rp2350_rv/rv_membus.c:451/459); the guest could not toggle CS at all while the RV32 GPIO-out was dead (patch patches/pico-rp2350-sio-gpio-map.patch delivered + verified) — the SD column still needs an RV32 CS watch) | ABSENT (the IR path needs the IN-latch inject and the PIO observe tap — engine-side, the same gap as the ARM rows) | ABSENT (no DCMI silicon on the RP2040/RP2350) | NONE (no cell on the RV32 path — the OLED/MAX7219 cells pico-i2c / pico2 / pico2-spi run on the ARM cores only; the engine's RV32 core has no port model, so a display bus cannot be driven) |

Specs: pico-uart-sweep, pico-i2c, pico-spi, pico-595, pico-adc, pico-pwm,
pico-mp-i2c, pico-pio, pico-dma, pico2, pico2-spi, pico2-adc, pico2-pwm,
pico2-mp-i2c, pico2-rv32, multi-board-uart, arch-clocks,
pico-periph (EEPROM readback: PICO_EE_RB / PICO_NVS_RB),
pico2-periph (EEPROM readback: PICO2_EE_RB / PICO2_NVS_RB),
pico2-pio-dma (M33 PIO/WS2812 + M33 DMA), pico-usb (M0+ + M33 USB CDC),
pico-gpio-in (M0+ + M33 GPIO-in: `PICO_IN_LEVEL:0:1` / `PICO2_IN_LEVEL:0:1`),
pico-components (Pico 1 + Pico 2 component compatibility sweep, one
component per cell with the host model's state as the verdict; families via
`PICO_COMP_FAMILIES`, names via `PICO_COMP_ONLY`; outputs = 16/16 green),
pico-exti (M0+ + M33 IO_BANK0 edge ISR: `PICO_EXT_CNT:0..9` / `PICO2_EXT_CNT:0..20`),
pico2-rv32-arduino (RV32 with a REAL arduino-pico RISC-V sketch: `RV32_UART:OK`, `RV32_ADC:512:102`),
pico2-w-wifi-gateway, pico2-eth-gateway, pico2-w-lan, pico2-w-ap2,
pico2-w-http-gateway, pico2-eth-lan, pico2-eth-http-gateway,
pico-eth-w6300-gateway, pico-eth-intn-gateway.

Pico coverage lane 2026-10-20 (lane/pico-cov) + 2026-10-22 (lane/pico-cov2):
the PIO/DMA/EEPROM/USB-DEV columns above are green with real cells, and
2026-10-22 added **GPIO-in (M0+ + M33)**, **EXTI (M0+ + M33)** and the
**RV32 Arduino** cell. The remaining NONE cells are **engine-side**, not
frontend-side, and are listed as owner asks in HANDOVER-LANE-pico.md §5 and
HANDOVER-LANE-pico-cov2.md §5:
(a) no runner→IN-latch inject export — **the blocker is gone on the
frontend side** (the runner reaches `gpio_set_input_pin` through the
engine's devtools script path, `patches/pico-in-latch-inject.patch`
delivers the clean export): GPIO-in and EXTI are green on BOTH boards;
(b) the ARM path never drives the SPI CS line — **PROVEN AT RUNTIME
2026-10-22** (the SD model's `cs_active` stays 0 and `sdcard_spi_xfer()`
returns 0xFF forever: R0/R8/R41/R58 = all 0xFF while 60 MOSI bytes reach
the engine's SPI mirror with **0 CS events**; patch
`patches/pico-sd-cs-watch.patch` delivered);
(c) M33 SHA-256 = the engine's CSR bit map is wrong (START/WDATA_RDY/SUM_VLD
swapped vs silicon, so `sha256_wait_valid_blocking()` never returns) —
**re-measured 2026-10-22 headless**: `PICO2_SHA_STARTRC:0` +
`PICO2_SHA_WRITTEN` and NO digest; patch
`patches/pico-m33-sha256-csr-map.patch` delivered;
(d) M33 WDT = the ROM patch is not re-applied after a watchdog reboot (the
guest dies on the unpatched RP2040-format ROM); patch
`patches/pico-m33-wdt-rom-patch.patch` delivered;
(e) I2S = the engine has no I2S peripheral and the PIO-TX path has no
observe tap;
(f) **RP2350 RV32 GPIO-out is dead** (2026-10-22): RP2350 interleaves the
SIO GPIO registers while the engine implements the RP2040 map for both
chips, and the RISC-V core has no GPIO coprocessor — patch
`patches/pico-rp2350-sio-gpio-map.patch` delivered + VERIFIED (the guest
readback 0 → 1 in a patched build, M0+/M33 unchanged).

Component-compatibility lane 2026-11-22 (`tests/e2e/pico-components.spec.js`,
one component per cell, both boards, host-model state as the verdict):
**outputs 17/17** (LED, RGB LED, 7-segment, motor, relay, servo, buzzer,
stepper, biaxial-stepper — 1157 outer steps / 2082.6° while the inner gimbal
stays 0; 5 W speaker tone path; L293D enable + IN1/IN2 → OUT1 5 V / OUT2 0 V;
L298N-style motor driver ENA/IN1 → OUT1 5 V while IN2 keeps OUT2 at 0; A4988
full-step indexer ends on phase 3 = 1A/2B high, 1B/2A low after three STEP
edges; NPN low-side switch pulls the collector from 5 V to 0.2 V with the
base high, and releases it to 5 V with the base low; NeoPixel matrix and
ring both accept the PIO0 SM0 RX-mirrored 3-pixel GRB frame → 3 active
pixels), **displays 7/7**
(SSD1306 OLED, LCD2004 and LCD1602 both over I2C0; ePaper 2.9" accepts the
0x24 RAM-write command and 32 data bytes → `ramPointer` 32; LCD2004/LCD1602
parallel decode the RS/E/D4–D7 strobes; TM1637 bit-bang digits reach 0x3f,
0x06, 0x5b, 0x4f), **inputs 22/22**
(potentiometer wiper at 50% → 2048; pushbutton held closed → LOW; both 6 mm
pushbutton types pressed → LOW; LDR module → ~401; soil moisture 50% → 1.65 V;
NTC 25 °C → 1.65 V; NTC module 25 °C → 2.5 V → ~3100; bare photoresistor
500 lx → 2.44 V → ~3030; slide pot 25% → ~1024; joystick (0.25,0.75) →
GP26/GP27 ~1024/~3071; slide switch → LOW; 4×4 keypad scan reports key 5 as
`KP:1,0`; 74HC165 loads 0x80 and clocks it back out MSB-first; HX711 5 kg
and 50 kg at 2.5 kg both report raw 1050 over a 24-clock read; HC-SR04 ECHO
measures 5800 µs for 100 cm; IR NEC decodes 0xE0E040BF; DS18B20 SKIP-ROM
scratchpad read prints TEMP:25.00; HP4067, rotary encoder and keypad),
**passives 2/2** (diode forward drop: GP16 anode high → cathode 2.6 V =
A − 0.7 V read as ~3226 ADC counts, floating after the anode drops;
photodiode light 50 with a 3.3 V reverse bias → anode 1.65 V = ~2048
counts), **SPI 5/5** (MAX7219 frame
12,1,10,8,11,7,1,126,2,48 → matrix[0]=0x7E; 74HC595 latches 0x81 into
outputs; NLSF595 latches 0x000004 → R1 high; Nokia 5110 fills 100 % of its
84×48 framebuffer; ILI9341 accepts a 256-pixel RAMWR window) and **I2C 7/7** (PCA9685 and PCA9865: duty 50 % / full on from raw register
writes; MPU6050 `MPU_ACC:0,0,16384`; BMP180 `BMP_ID:55` / `BMP_UT:36760`;
DS1307 `RTC:12:… D1/1/2024`; ADXL345 `ADXL_ID:E5` / `ADXL_XYZ:0,0,256` with
POWER_CTL=8; FT6206 touch `TS_ID:11` / `TS_TD:0`). 60 component types,
120 green cells; every cell is green on BOTH
boards (verified board-by-board on 2026-11-22 with `PICO_COMP_BOARD`;
chunks stay under 15 minutes so a long headless run cannot take the app
down). Another 9 cells are `blocked`, each with a measured reason, so every
peripheral type in the catalog is accounted for: SPI master reads
(s: sd-card, mfrc522, nrf24l01, cc1101), I2S (t: inmp441, sph0645,
max98357, pcm5102) and the STM32-LTDC-only panel
(ltdc-display, no RP2040/RP2350 LTDC). No cell is weakened to make it green.

### Pico ARM vs RISC component / WiFi / BLE coverage (2026-11-28)

Representative host-truth cells (`pico-components.spec.js`, `PICO_COMP_ONLY=led,
pushbutton,oled,max7219,potentiometer,servo,ds18b20`, `--workers=1`,
`TMPDIR/TEMP/TMP=$PWD/.tmp-vitest`). Each cell checks the **host component
model** (liveOop state), not just guest serial. Board selection is opt-in via
`PICO_COMP_BOARDS=pico,pico2,pico2rv,picow,pico2w`.

| Board / core | Board type / FQBN | LED GPIO-out | Button GPIO-in | I2C OLED | SPI MAX7219 | ADC pot | PWM servo | 1-Wire DS18B20 | Total |
|---|---|---|---|---|---|---|---|---|---|
| Pico (RP2040 M0+) | `openhw-pico` / `rp2040:rp2040:rpipico` | PASS | PASS | PASS | PASS | PASS | PASS | PASS | **7/7** |
| Pico 2 (RP2350 M33) | `openhw-pico-2` / `rp2040:rp2040:rpipico2` | PASS | PASS | PASS | PASS | PASS | PASS | PASS | **7/7** (5 first run + 2 rerun after HMR flake) |
| Pico 2 RISC-V | `openhw-pico-2` `attrs.arch=rv32` / `rp2040:rp2040:rpipico2:arch=riscv` (`pico_2_rv32`) | **PASS 2026-11-29** (`illuminated:true`, A=3.3 V) | PASS | PASS (`i2cRxBytes=14976`) | PASS (`spiRxBytes=10`, matrix `0x7E,0x30`) | PASS (`POT:2048`) | PASS (`angle=90`, raw pwm **and** `analogWrite()` cell) | **PASS 2026-11-29** (`TEMP:25.00`, `pinToggles.DQ=259`) | **7/7** |
| Pico W (RP2040 M0+ + CYW43) | `openhw-pico-w` / `rpipicow` | PASS | PASS | PASS | PASS | PASS | PASS | PASS | **7/7** |
| Pico 2 W (RP2350 M33 + CYW43) | `openhw-pico-2-w` / `rpipico2w` | PASS | PASS | PASS | PASS | PASS | PASS | PASS | **7/7** (6 first run + 1 rerun after HMR flake) |

RV32 failures share one root cause: RP2350 interleaves the SIO GPIO registers
while the engine implements the RP2040 map for both chips, and RISC-V has no
GPIO coprocessor — `gpio_put(HIGH)` lands on OUT_CLR and OE_SET is dropped
(`patches/pico-rp2350-sio-gpio-map.patch`, delivered + verified in an owner
build, not committed). LED model stays `illuminated=false, A=0V`; DS18B20
never sees a DQ reset (`TEMP:0.00`, `ow_state=IDLE`). Hardware I2C/SPI/PWM
register paths DO work on RV32 with a device attached (OLED/MAX7219/servo
green), narrowing the earlier "RV32 SPI/I2C NONE" note.

Radio evidence (unified gateway `:5030` kept running throughout):

| Capability | Cell | Result | Host / gateway truth |
|---|---|---|---|
| Pico W WiFi join + DHCP | `pico-wifi-gateway` | 1/1 | `STATUS=3`, `IP=192.168.4.2` (gateway pool) |
| Pico 2 W WiFi join + DHCP | `pico2-w-wifi-gateway` | 1/1 | `STATUS=3`, `IP=192.168.4.2` |
| Pico W TCP echo (2 STA) | `pico-wifi-lan` | 1/1 | `SRV-ECHOED`, `CLI-RX:ECHO:HELLO-LAN` in one room |
| Pico 2 W TCP echo (2 STA) | `pico2-w-lan` | 1/1 | `SRV-IP=192.168.4.20`, `CLI-IP=192.168.4.21`, `SRV-STATUS=3`, `SRV-RX:HELLO-LAN`, `CLI-RX:ECHO:HELLO-LAN` |
| Pico W DNS via gateway | `pico-wifi-dns` | 2/2 | `DNS-SERVER=192.168.4.1`, `example.com → 104.20.23.154` / `172.66.147.243` |
| Pico W SoftAP + TCP server | `pico-wifi-ap-serve` | 1/1 | `APS-MODE=2`, `APS-IP:192.168.4.1`, `APS-STA-IP=192.168.4.2`, `APS-STA-RX:AP-ECHO:HELLO-AP-SERVE` |
| Pico W / Pico 2 W BLE HCI | `pico-ble` (NEW) | 2/2 | Host controller recorded `0x0C03, 0x2006, 0x2008, 0x200A, 0x200B, 0x200C` via gateway `/api/ble-gateway` → TCP :9544; injected virtual-peer LE ADV report → guest `ARM BLE SCAN-OK` |

BLE implementation: the engine's `_picoemu_bt_hci_{enable,pop_tx,push_rx}`
were already byte-present (owner source `src/cyw43.c` + `src/picoemu_wasm.c`,
native `-bt-hci` parity); `pico-runner.ts` now bridges the H4 ring to the
gateway (opt-in `ble: 'hci'`, off by default). Curated owner firmware
`ble_adv{,_pico2}.uf2` mirrored under `public/firmware/`. WiFi gateway cells
re-run 2/2 with the final engine bytes.

### Blocker fixes 2026-11-29 (owner engine rebuilt, one matched pair)

| Fix | Root cause | Evidence |
|---|---|---|
| RV32 GPIO-out / 1-Wire | RP2350 interleaves SIO registers; engine used the RP2040 map, and `rv_sio_write` swallowed OE_SET (0x38) as a legacy HI register | `src/gpio.c` `sio_gpio_addr()` + `src/rp2350_rv/rv_membus.c` RP2350 OE path; headless OUT latch `0x28000`, OE latch `0x28000`; e2e LED `illuminated:true` A=3.3 V, DS18B20 `TEMP:25.00` |
| RV32 `analogWrite()` trap | `__mulsf3` uses `packh` encoded by the Hazard3 toolchain with `funct3=7`; engine only decoded 5 | `src/rp2350_rv/rv_cpu.c` dual PACKH encoding; guest reaches `RVPWM_SET` (was PC `0x20000686` = `__halt_on_unhandled_exception`) |
| RV32 float multiply returned 0 | `h3.bextmi` (I-format, opcode 0x0B funct3=4, funct7=0x0E) was misclassified as R-format, extracting the shift from `x23` instead of the immediate | same file: decode R/I by funct3; `__mulsf3` now computes `2*3=6`, `255*2000=510000`; `analogWrite` DIV=0xB71/TOP 0xFF → host servo `angle:91.7`, `pulseUs:1490`, `freq:100` in `pico-rv32-pwm.spec.js` (1/1) |
| BLE with real controller | runner H4 bridge was unwired; gateway `/api/ble-gateway` proxies to Bumble on :9544 | `pico-ble-real.spec.js` 2/2 with real `bumble.apps.controllers` on :9544/:9545; independent Bumble scanner saw `ADV … DATA 02010606094241524d00` (BARM) from both boards |
| Internal BLE room | engine's 0x88B5 ADV path needs distinct MACs; native `-mac` had no browser equivalent | new `_picoemu_set_mac` export + board attr `macAddress`; `pico-ble-room.spec.js` 1/1: 73 host-injected room frames → guest `ARM BLE SCAN-OK` |

Additional component sweeps (`PICO_COMP_FAMILIES=displays,i2c,spi,passives`,
`--workers=1`, no-HMR server): Pico M0+ **21 passed / 5 skipped** (pre-existing
blocked cells: LTDC panel + 4 SPI master-read devices); Pico 2 RV32 **20 passed
/ 5 skipped / 1 skipped-with-reason** — `ili9341` is a real engine-side RV32
stall (guest prints only `ILI_RDY` in the 512-transfer RAMWR loop, host
`writeCount=0`, while MAX7219/NLSF595 SPI pass; warm rerun reproduced). Three
ARM regression cells hit `page.goto` timeouts (local server hiccup, not an
engine failure) and passed on warm rerun (6/6); WiFi gateway specs re-ran 2/2.

Engine bytes now glue `6db7199b` + wasm `c52436a0`, rebuilt from ONE
`./build_wasm.sh` run and copied byte-identically to all three repo mirrors;
owner `ctest`: **509/509**; `npm run build` green; `check:engine-bytes` green.

### BLE GATT (2026-11-29)

`tests/e2e/pico-ble-gatt.spec.js` (internal) **1 passed**; new
`pico-ble-gatt-external.spec.js` **2 passed** — TRUE external-central GATT on
both W boards.

- Internal: Pico 2 W in RV32 mode (`openhw-pico-2-w`, `arch=rv32`, owner's
  `wifi_ble_gatt_rv32.uf2`) performs a real LE connection via the engine's
  host-side GATT DB and prints, in order,
  `GATT_CONN → GATT-MTU-OK → GATT-READ-OK → GATT-WRITE-OK → GATT-DONE`.
- External: Pico W (`openhw-pico-w`) and Pico 2 W (`openhw-pico-2-w`) run the
  owner's `ble_adv{,_pico2}.uf2` with `ble:'hci'`; a REAL Bumble central
  (`bumble.apps.controllers` on :9544/:9545, `Peer` GATT client) scans,
  connects, and performs ATT read/write against the engine's host-side GATT
  DB through the new engine bridge. Exact bytes from both boards:
  `CENTRAL_READ1:5069636f2d656d` (7-byte DB value "Pico-em" at handle 0x0011),
  `CENTRAL_WRITE:aabbccdd` (handle 0x0012),
  `CENTRAL_READ2:aabbccdd` (write persisted in the DB), `CENTRAL_DONE`.
  Guest serial: `ADV-OK → LISTEN`; the ATT operations are external-controller
  truth, not guest serial claims.
- The engine bridge (`src/cyw43.c`): while in JS H4 mode, LE Connection
  Complete from the external controller allocates a GATT link with the
  controller's handle, and incoming ACL/ATT requests (CID 4) on that handle
  are served from the same host-side DB; `bt_gatt_send_acl()` emits the ATT
  reply back onto the H4 TX ring instead of the guest's B2H ring.
- Research that identified the path: pico-sdk's
  `btstack_hci_transport_cyw43.c` (https://github.com/raspberrypi/pico-sdk/blob/master/src/rp2_common/pico_cyw43_driver/btstack_hci_transport_cyw43.c)
  shows BTstack needs the CYW43 chipset script and a polled H4 read path;
  Bumble's virtual controllers (https://github.com/google/bumble,
  https://google.github.io/bumble/) provide linked H4 TCP transports;
  RootCanal (https://github.com/google/rootcanal) confirmed the stall was not
  a Bumble-only shim gap. The Arduino BTstack guest stalled in `BLE.begin()`
  with both controllers (trace `…0x2018×4, 0x200B`), so the engine-side bridge
  onto the proven GATT DB is used instead — no fake bytes.

`pico-ble-real.spec.js` advertising proof re-ran **2/2** with real Bumble;
`pico-ble.spec.js` fake-controller cell 2/2; `pico-ble-room.spec.js` 1/1 —
all 8 BLE cells green together. WiFi gateway specs re-ran 2/2, and component
cells (led/servo/DS18B20 on pico/pico2/pico2rv) 9/9 after warm reruns.

Engine bytes now glue `6db7199b` + wasm `c52436a0`, rebuilt from ONE
`./build_wasm.sh` run and copied byte-identically to all three repo mirrors;
owner `ctest` 509/509; `npm run build` green; `check:engine-bytes` green.

### Connected virtual BLE network + guest-defined GATT DB (2026-11-29)

Two new cells close the two remaining radio gaps in the previous section:

| Capability | Cell | Host truth |
|---|---|---|
| Two guest BLE devices on one room + host virtual central | `pico-ble-multiroom.spec.js` | two Pico W guests (distinct CYW43 MACs `DE:AD:BE:EF:CA:FE` / `DE:AD:BE:EF:00:02`) in one gateway room: 38 LE ADV frames each (0x88B5), each guest prints `SCAN-OK` for the other; host-injected `0xF0` CONNECT_REQ + ATT read/write produce **6 name reads, 6 write acks, 6 read-backs from EACH MAC**: `0b 5069636f2d656d`, `13`, `0b 4d554c5449424c45` ("MULTIBLE"). |
| External Bumble on a GUEST-DEFINED characteristic | `pico-ble-gatt-guestdb.spec.js` | Bumble reads handle `0x0015` / UUID `0x2A58` (absent from the engine's static 0x0010–0x0014 DB): `CENTRAL_READ1:47554553444221` ("GUESTDB!"), `CENTRAL_WRITE:42554d424c452121`, `CENTRAL_READ2:42554d424c452121` on both W boards. |

- Engine (`src/cyw43.c`): `bt_gatt_register_attr()` adds/replaces an attribute
  and marks it `guest`; `bt_gatt_db_reset()` preserves guest rows across the
  LE Connect reset. WASM export `_picoemu_gatt_register_attr` + vendor HCI
  `0xFCD2` (intercepted in JS H4 mode) are the host/guest halves of the ABI.
  Runner: board attr `gattDb` registers rows for bare-metal guests.
- Browser transport fix (`src/picoemu_wasm.c`): `picoemu_eth_push_rx` used a
  boolean `eth_from_gateway` that suppressed all WS uplink frames generated
  during gateway RX delivery — including synchronous room-GATT ATT replies.
  It now suppresses only the injected buffer by pointer/length identity;
  native `-net-peer` was already correct. This is the minimal transport
  needed for a connected virtual BLE network in the browser.
- Native `ctest`: **510/510** (new `test_gatt_guest_db_bridge` verifies
  register → connect → read "GUESTDB!" → write "BUMBLE!!" → read-back).
- Regression on the final bytes: the original 8 BLE cells + WiFi
  gateway/LAN/DNS/AP specs 15/15 (the two `pico-ble-real` runs needed the
  scanner script, so it is now committed at
  `tests/e2e/fixtures/bumble_scan.py` instead of an untracked `/tmp` file),
  plus both new cells 3/3 and the Pico component matrix
  (`picow,pico2w` × led/pushbutton/oled/max7219/potentiometer/servo/ds18b20)
  14/14.

Engine bytes now glue `6db7199b` + wasm `c52436a0`, rebuilt from ONE
`./build_wasm.sh` run and copied byte-identically to all three repo mirrors;
`npm run check:engine-bytes` green.

Honest remaining limits: (1) RV32 ILI9341 large SPI frame stall (skipped with
exact reason, not weakened); (2) full family chunks on the W variants were not
re-swept (only the 7 representatives); (3) ARM-family board counters are not
surfaced in e2e `liveOop`; (4) the guest-DB bridge is registered by the host
runner / guest vendor HCI — a full BTstack-created attribute database inside
a MicroPython guest is not introspected from guest RAM; (5) the
fake-controller cell (`pico-ble.spec.js`) is retained and labelled separately
from the real-Bumble cell.

Findings:
(g) **M33 FPU is not emulated** (`include/rp2350_arm/m33_cpu.h`: "FPU
(optional, not yet implemented)"). Measured on Pico 2: `ADD=0.00 MULT=0.00
DIV=0.00` and `(float)i=0.00`, while compile-time-folded constants stay
correct (`(int)3.75f=3`, `150e6/510000=294`). Pico 1 (M0+, soft-float) is
unaffected. Consequence: arduino-pico's float-based `analogWrite()` writes
DIV=0/TOP=0xFEFF on the M33, so the standard Arduino PWM call is broken on
Pico 2 until the engine implements VFP arithmetic. Runner workaround: the
sweep drives integer `pwm_config_*` registers instead (2kHz/50% tone,
50Hz/1472us servo) — the component models are proven, the Arduino helper is
not;
(h) **PIO-based `Servo` library cannot be proven**: arduino-pico's `Servo`
is PIO (`libraries/Servo/src/servo.pio`), and the engine steps PIO only
once per guest instruction — a sketch sitting in `delay()` never advances
the state machine, and the engine's GPIO VCD tap records only SIO writes,
not PIO `gpio_set_pin` output. The servo component is proven on both boards
via hardware PWM; `Servo.h` stays an engine ask (PIO timing + an observe
tap), consistent with the P2 "no cells written yet" note in
`vendor/emulator-hook-specs/pico-emu.md`;
(i) **buzzer silence detector mis-detected the board clock** (fixed in the
component model, `openhw-buzzer/logic.ts`): it scanned the runner's
instance map for a board type, but that map holds components only, so every
Pico fell back to the AVR 16MHz window (1.6M steps) while one Pico tick is
~2M steps — the model declared silence on every tick and never stayed
buzzing. It now uses the runner-agnostic `_boardCyclesPerUs` service
(125/150MHz), preserving the AVR path exactly.

(j) **Pico I2C master reads — RESOLVED 2026-11-06** (engine + runner):
the SDD jsmirror now tracks a real register pointer per transfer and serves
reads from a per-address 256-byte image that the runner refreshes every tick
(`picoemu_jsmirror_set_map`, fed by each model's `onI2CReadRequest(0, 256)`),
instead of the old hardcoded `0xFF`. Two more engine fixes were required:
write-only DW transactions now emit an implicit START (the SDK sets RESTART
only for repeated starts, so the first register-pointer write was invisible
to JS models — ADXL345 POWER_CTL stayed 0), and the SDD registry gained
`picoemu_sdd_reset` + `picoemu_sdd_add_keep` so the I2C and SPI mirrors
coexist (the legacy `picoemu_sdd_add` reset the registry on every call, so
attaching SPI after I2C detached the FT6206 at 0x38). Proven with raw-Wire
cells on BOTH boards: MPU6050 `MPU_ACC:0,0,16384`; BMP180 `BMP_ID:55` +
`BMP_UT:36760`; DS1307 `RTC:12:… D1/1/2024`; ADXL345 `ADXL_ID:E5` +
`ADXL_XYZ:0,0,256` (POWER_CTL=8); FT6206 touch `TS_ID:11` + `TS_TD:0`.
The five cells are promoted (no `blocked` reason) in
`tests/e2e/pico-components.spec.js`.

(k) **GPIO strobes shorter than one runner tick do not cross the model
boundary** (blocks HC-SR04, the parallel HD44780 displays, DHT/IR
pulse-width protocols, and any bit-banged protocol whose handshake fits
inside a tick). The Pico runner samples GPIO levels once per tick (~16 ms)
instead of dispatching edges: (1) component→guest: the HC-SR04 model
measures correctly (`lastMeasurement` 100 cm, `echoDurationUs` 5800) but
its 5.8 ms ECHO pulse is sampled as a level, so the guest's `pulseIn()`
returns 0 (`SR:0`); (2) guest→component: the 4-bit LCD write sets RS +
nibble + E high + E low inside one tick, so the model never observes the
E falling edge that latches a nibble and its lines stay blank (the I2C
backpack variants are proven, because the I2C mirror delivers bytes).
Fix belongs on the runner/engine side — an edge-timed GPIO path (the
per-tick IN-latch script cannot carry a sub-tick pulse) — not in the
component models. Both cells are `blocked` in the sweep, not weakened.

(l) **Four engine components had no `LOGIC_REGISTRY` entry** — the UI could
place `openhw-pushbutton-6mm`, `openhw-6mm-pushbutton` (the 4-pin variant,
same `Pushbutton6mmLogic`), `openhw-74hc165` and `openhw-biaxial-stepper`, but
the worker never instantiated their models (`liveOop` stayed `{}` and no
telemetry was emitted). Registered in
`src/worker/registries/component-registry.ts` on 2026-11-06.

(m) **Biaxial stepper dropped every step under per-pin dispatch** — its
`processStepper` released the phase on any invalid coil mix, so a row change
where one coil pin updated before its complement reset `currentPhase` to -1
on every tick; the model counted 0 steps while the pins toggled 568 times.
Fixed by releasing the phase only when both coils are unpowered (same rule as
the proven stepper-motor model). Measured after: 1157 outer steps on Pico 1
and 1175 on Pico 2, inner angle untouched.

(n) **`openhw-hx711_50` is routed to the 5 kg logic class** — the registry
maps both `openhw-hx711_5` and `openhw-hx711_50` to `HX711Logic`
(`openhw-hx711_5`), while `openhw-hx711_50/logic.ts` is an older skeleton
(`HX711Logic_50`) that is never instantiated. The sweep therefore proves the
50 kg cell against the app's actual behavior: 2.5 kg → raw 1050 on the 5 kg
scale, not the 50 kg skeleton's 21000-count scale. Decide whether to wire the
50 kg class and give it its own scale or remove the dead file.

(o) **Raw `SPI.transfer()` without `SPI.beginTransaction()` blocks the
guest** — the ePaper cell first stalled inside the first transfer (serial
stopped between the CS-low marker and the next line, `ramPointer` 0) until
the sketch added `SPI.beginTransaction(SPISettings(4000000, MSBFIRST,
SPI_MODE0))`, the same call the working ILI9341 cell already made. Worth
documenting in the SPI recipe; no engine change needed.

(p) **Event-only input components have no headless injection path** —
`openhw-rotary-encoder`, `openhw-ir-remote` and `openhw-ir-receiver`
act only on `onEvent` (`rotate-cw/ccw`, `press/release`, `button_press`).
`window.OpenHWE2E` exposes setup/run/stop only and nothing in the UI emits
`rotate-cw`/`rotate-ccw` (repo grep: zero producers), so no headless cell can
turn the knob or press the button. Blocked until the UI or E2E surface gains
a component-interaction entry point.

(q) **The Pico cannot energise a 5 V relay coil** — `openhw-ks2e-m-dc5`
switches only when the coil differential exceeds 3.5 V; a GPIO tops out at
3.3 V, and the board's `5V` pin is not a modeled source (only pins named
`VCC`/`vcc`/`1` on a 3V3 net are driven by the ADC rail hack). Even an
external transistor has no 5 V rail to switch. Blocked until the runner
models a powered 5 V rail.

(r) **`openhw-hp4067` mux — RESOLVED 2026-11-06**: the part had a manifest +
UI module but no logic class or `LOGIC_REGISTRY` entry, so the worker never
instantiated it. `openhw-hp4067/logic.ts` now models the passive 16-channel
switch (S0-S3 select, EN active LOW, selected channel voltage on SIG) and the
cell is green on both boards: channel 0 wired to GP16 HIGH reads 4095,
channel 1 wired to GP17 LOW reads 0, `activeChannel=1`, `enabled=true`.

(s) **SPI master reads cannot be answered in time** — full-duplex devices
need MISO during the same tick the guest clocks the byte. The engine has
`picoemu_spimirror_inject`, but the PL022 model executes each DR write
synchronously inside the engine step while the runner drains the mirror only
afterwards (`drainSPIMirror` also discards `exchange()`'s return), so every
read latches 0xFF. Write-only SPI is fully proven (MAX7219, 74HC595, NLSF595,
Nokia 5110, ILI9341, ePaper). Blocks `sd-card`, `mfrc522`, `nrf24l01`,
`cc1101`. (The FT6206 touch half of `ili9341-touch` is green through the
I2C mirror; only the TFT's SPI read path would need this.)

(t) **No PIO I2S observation tap** — `inmp441`, `sph0645`, `max98357` and
`pcm5102` speak I2S over BCLK/LRC/DIN; the runner's PIO pump only drains
NeoPixel RX frames. Blocked until the pump exposes an I2S lane.

(u) **1-Wire has no Pico dispatch path** — `dispatchOptionalProtocols` has no
Pico caller, and the DS18B20 reset/presence handshake is shorter than one
runner tick, so `openhw-ds18b20` cannot be addressed. Blocked until the
engine gains a per-edge 1-Wire path (same root as (k)).

Camera is ABSENT (no DCMI silicon on RP2040/RP2350). Cells must stay RED
until the engine lands — do not weaken them to HIGH-only.

## ESP32 (DevKit + CAM shell — survey-verified 2026-10-09)

**Engine bytes:** repo-pinned `src/engines/esp32-emu/dist/sab/` — SAB proxy `3c5c1866` + worker entry `4afe24dd` (the OpenHW-patched bytes: node:crypto MD5 stub + inline `CMD_GET_WIFI_STATS`/`CMD_GET_TWAI_TX` service while RUN=1); engine wasm `public/wasm/esp_engine_wasm.wasm` `d6d17d79` + ROM `public/firmware/esp32-v3-rom.bin` `445981c7`. Owner folder verdict 2026-10-20: **NOT BUILT** for the SAB pair (the owner's `dist/` was deleted mid-session) and **DIFFERENT** for the engine wasm (the repo copy carries the OpenHW patches on purpose). Refresh recipe: `src/engines/esp32-emu/README.md`.

| Board | UART | I2C | SPI | ADC | PWM/LEDC | DAC | DMA | GPIO-in | 1-Wire | DHT-RMT | TWAI | I2S | Camera | MicroPython | WiFi/ETH | SD-SPI | Display-ext | Touch |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openhw-esp32 | FULL | FULL | FULL | FULL | FULL | FULL (loopback) | NONE | FULL (static rails, switch wiper both directions, pushbutton w/ external 10k, keypad, joystick ADC; `INPUT_PULLUP` alone and output readback are engine gaps P4/P5) | FULL (bit-bang + Dallas, centrally green) | FULL (RMT transport) | PARTIAL (RX only; TX needs ACKing peer) | FULL (DAC out) | FULL (QQVGA via camboard) | FULL (I2C) | NONE (deferred) | NONE | FULL (SSD1306 I2C, ILI9341 SPI, ePaper full frame, N5110 fill, LCD1602 I2C, MAX7219 VSPI) | NONE |
| openhw-esp32-cam | FULL | NONE | NONE | NONE | NONE | ABSENT (no 25/26 on shell) | NONE | NONE | NONE | NONE | NONE (no 21/22 on shell) | NONE | FULL (QQVGA) | NONE | FULL (gateway DHCP + 2-board LAN + HTTP/NAT 2026-10-20; LAN cell FLAKY: 2nd ESP32 board sometimes never joins — client serial stops after CCLI-BEGUN while the server side completes) | NONE | NONE | NONE |

### ESP32 A/B board: `openhw-esp32sc` (esp32sim classic, 2026-11-28)

A second, pin-identical DevKit shell runs the **same compiled Arduino merged
`.bin`** on esp32sim's Xtensa LX6 core so the two engines can be A/B'd in the
browser. Component: `openhw-studio-emulator/src/components/ESP32SC/` (type
`openhw-esp32sc`, label `ESP32 (esp32sim classic)`, same 40-pin map). Family
`esp32sc` in `src/worker/boards-registry.ts` → `runners/esp32sc-runner.ts` →
`esp32sim`; `openhw-esp32` still → `runners/esp32-runner.ts` → `esp32-emu`
(proved by the catalog resolution cell in the A/B spec).

**Engine bytes:** pinned `esp32sim-bridge.wasm` md5 `d8563cce74b261861b0fbd9e32bae514` (sha256 `c4ea33cd0c890b80ee60f662efceb4a2ed973221cc684af2d984dade3fdc4499`)
(the clone's rebuilt bridge WASM; byte-identical in `src/engines/esp32sim/`,
`public/vendor/board-engines/esp32sim/` and `public/wasm/`). Mask ROM:
`public/firmware/esp32sc_rev300_rom.elf`, sha256
`920b70635440517866aab2230964a570d2cf2b676658d93c52fbac108c1cca31`
(Espressif esp-rom-elfs 20241011, Apache-2.0). Boot path (direct WASM ABI, no
worker glue): `esp32sim_new_bridge` accepts classic boards, so
`esp32sim_new('esp32', 4, 0)` → `esp32sim_load(kind 0, ROM ELF)` →
`esp32sim_load(kind 5, merged flash)` → `esp32sim_boot` → bounded 1 M-cycle
`esp32sim_run` slices from the runner's 8 ms tick.

**Unified gateway (opt-in, frame-level):** `esp32sc-runner.ts` wires
`GatewayLink` to the WASM `esp32sim_ethernet_*` relay only when the board
attrs carry `gateway:1` / `gatewayUrl`; with them absent there is no socket,
no pump and no extra WASM call (gateway-off A/B before/after: guest/wall
**1.000 → 0.999**, needle wall **2427 → 2474 ms**, both well inside the ~5 %
host noise). On, `tests/e2e/esp32sc-gateway.spec.js` proves guest assoc
`STATUS=3`, DHCP lease `IP=192.168.4.3`, HTTP `200` / `hello-openhw` through
`10.150.211.85:8092`, room `esp32sc-gw-room`, frames out/in `18/34`.
`BOARD_IP` is handled when present but the gateway does not emit it in
frame-relay mode (status `ip` is empty; the lease arrives over Ethernet).
Classic ESP32, S3, C3 and C6 all implement `set_ethernet_relay` /
`take_ethernet_frames` / `receive_ethernet_frame` in their SoC crates; this
runner is classic-only.

| Board | Engine | Host serial component (guest needle) | Capabilities claimed | Hard gaps |
|---|---|---|---|---|
| `openhw-esp32sc` | esp32sim | FULL — `AB_NEEDLE` + repeated `ABT <millis> <counter>` rows | `uart`, digital GPIO in/out, I2C/SPI/ADC/PWM/I2S host bridge, SSD1306 OLED + MPU6050 host truth, opt-in frame-level unified-gateway WiFi relay | no one-wire/RMT, camera, BLE or MicroPython |

**I2C host-device fix (2026-11-29):** a wired SSD1306 OLED stayed dark even
though the guest printed its `SC_OLED_HELLO` needle. Three runner-side faults
were proven and fixed in `src/worker/runners/esp32sc-runner.ts` (evidence:
`tests/e2e/esp32sc-oled.spec.js`, `wasm/openhw-probe/esp32sc-oled-abi-proof.mjs`):
1. `esp32sim_bridge_i2c_take` was called with 4 args instead of the ABI's 5
   `(emu, bus, addr, ptr, cap)`, so `cap` arrived as `undefined→0` and no
   guest bytes were ever drained (`i2cWrites=0`).
2. The shared GPIO input pump pushed the OLED's idle-0 V SDA pin into GPIO21
   as a constant LOW; the classic I2C controller refuses to enable when
   SCL/SDA read low, so `Wire.begin()` silently failed. Wired SDA/SCL pins
   are now held at their open-drain pull-up HIGH level in this runner.
3. The byte-only WASM capture loses guest START/STOP edges, so the synthetic
   per-batch STOP reset the SSD1306 control-byte state and its `0x40` data
   burst was decoded as commands. The runner now drains one 8 KiB batch and
   reconstructs Adafruit control-byte framing (argument-aware). Host truth:
   `SC_OLED_HELLO` on serial, SSD1306 `vramFillPercentage` 0 → 3.4
   (78 lit VRAM bytes, the glyphs are legible), `i2cRxBytes` 0 → 1080,
   `displayOn` On; screenshot `/tmp/opencode/esp32sc-oled-improved.png`.
| `openhw-esp32` | esp32-emu | FULL — same sketch, same needles | unchanged (see rows above) | unchanged |

**A/B numbers** (`tests/e2e/esp32sc-vs-esp32.spec.js`, one cell per board,
same sketch, guest/wall from the guest's own `millis()` over a 6 s window).
Last clean run (3 passed / 2 skipped):
`openhw-esp32sc` needle at **4547 ms wall**, guest/wall **0.945**;
`openhw-esp32` needle at **5458 ms wall**, guest/wall **2.607** (esp32-emu
fast-forwards `delay()` idle time, so its guest/wall can exceed 1). An earlier
run on the same host measured 14282 ms / 0.998 and 4506 ms / 0.732 — the
needle wall time includes backend compile + engine/JIT warm-up and varies with
host load, so treat the steady-state ratio as the throughput signal and the
whole pair as one A/B sample, not a benchmark leaderboard. Both cells pass;
the two gap cells are `test.skip` with the engine fact in the test body, never
weakened.

Specs: esp32-i2c, esp32-spi, esp32-adc, esp32-pwm, esp32-dac, esp32-onewire,
esp32-dht22, esp32-twai (RX), esp32-i2s-tx, esp32-camboard (QQVGA camera),
esp32-camboard (cam shell), esp32-mp-i2c,
esp32-twai-tx (RX proven; TX oracle NO-GO engine-side), esp32-rmt-ir,
esp32-touch, esp32-cam-adc, esp32-gpio-in, esp32-nvs, esp32-interrupts
(centrally green), esp32-ili9341 (centrally green), esp32-sys, esp32-pcnt,
esp32-sdspi, esp32-epaper, esp32-n5110, esp32-wdt-sleep, esp32-cam-sweep,
esp32-cam-mp, esp32-cam-sdspi, esp32-freertos, esp32-hash-crc,
esp32-cam-wifi-gateway, esp32-cam-lan, esp32-cam-http-gateway,
esp32-displays (7-segment + TM1637, mid-run model sampling),
esp32-displays-ext (LCD1602 I2C + MAX7219 VSPI, mid-run model sampling),
esp32-inputs (pushbutton + keypad + joystick, real DOM interaction *after*
firmware boot), esp32-gpio-in-switch (slide-switch wiper flipped mid-run).

### Attached components on the DevKit shell (measured 2026-11-02)

Signal-in / signal-out to the component models, each with its own probe
circuit and a guest-side needle (no cell claims a component green from the
model's own state alone):

| Component | Circuit | Verdict | Needle (what the guest read) |
|---|---|---|---|
| LED, digitalWrite(GPIO2) | `esp1:GPIO2 → led:A`, `GND → led:C` | FULL | `vHistory` 3.3 V ×20, `pins.A=true`, 1.80 V drop / 8.18 mA, canvas lit; 162 publishes (80 H / 82 L) for a 300 ms blink |
| LED, LEDC duty 192 (GPIO16) | `esp32-pwm` | FULL | guest `ESPPWM_G:` = 192, model status `dim`, `glow=true` |
| OLED SSD1306 (I2C) | `esp32-user-oled` / `-debug` | FULL | `USER_OLED_READY`, vramFill 4.1 %, power On |
| TFT ILI9341 (SPI) | `esp32-ili9341` | FULL | writeCount 2400, vramFill 3.1 %, 240×320 |
| DHT22 (RMT) | `esp32-dht22` | FULL | 27.3 °C / 61.2 % |
| PIR motion (`wokwi-pir-motion-sensor`) | `pir:OUT → GPIO27`, `attrs.motion` true/false | FULL | `digitalRead(27)` = 1 with motion, 0 without |
| Photoresistor (analog) | `ldr:2 → GPIO34`, `attrs.lux` | FULL (ADC side) | lux 500 → `analogRead(34)` 3033; lux 200 → 1214 (tracks the model's 5 V ÷ 1023 mapping) |
| Pushbutton (external 10k pull-up) | `GPIO4 → btn:1l`, `GND → 2l`, `10k: 3V3 → 1l`, `pinMode(4, INPUT)` | FULL | DOM press mid-run → `BTN:0`, release → `BTN:1` (test: `esp32-inputs`) |
| Slide switch (wiper → GPIO13) | `3V3 → 3`, `GND → 1`, `2 → GPIO13` | FULL | guest read follows the wiper **both ways** while running: `GPIO13=1` → DOM flip → `0` → flip → `1` (test: `esp32-gpio-in-switch`) |
| 4×4 membrane keypad | rows `GPIO4/5/12/13`, cols `GPIO14/15/16/17` | FULL | DOM hold on key `5` during a matrix scan → `KEY:11` (row 1, col 1) (test: `esp32-inputs`) |
| Analog joystick | `VCC/GND`, `HORZ → GPIO34`, `VERT → GPIO35`, `SEL → GPIO25` | FULL (axes) / PARTIAL (SEL) | DOM drag mid-run → `analogRead(34)` and `analogRead(35)` leave 2048 together (2048 → 686); `SEL` needs an external pull-up (P4) (test: `esp32-inputs`) |
| DC motor | `motor:1 → GPIO26`, `GND → motor:2` | FULL | live `speed` 0.49 while the pin is HIGH (test: `esp32-actuators`) |
| Buzzer (passive) | `SIG → GPIO25`, `ledcAttach(25,1000,10)` + `ledcWrite(25,512)` | FULL | live `isBuzzing: true`, `frequency: 1000 Hz` (test: `esp32-actuators`) |
| Servo (RC PWM) | `PWM → GPIO13`, `ledcAttach(13,50,16)` | FULL (angle) / PARTIAL (width source) | 1500 µs → **92.7°**, 2000 µs → **141.2°** (exact for the 544–2400 µs band); the pulse width is recovered by disambiguating 50–400 Hz duty counts, so a firmware whose duty count fits two resolutions is ignored instead of guessed (`pwmWidthExact`) |
| LCD1602 (I2C PCF8574 0x27) | `SDA → GPIO21`, `SCL → GPIO22`, raw Wire HD44780 init | FULL | live `textContent` = `Hi1602`, `lineCount` 2, backlight true on every sample (test: `esp32-displays-ext`) |
| MAX7219 8-digit (SPI) | `DIN → GPIO23`, `CLK → GPIO18`, `CS → GPIO5` | FULL | live `matrix[0]` = 0x7E, `matrix[1]` = 0x30, `shutdown` false on every sample (test: `esp32-displays-ext`) |
| ePaper 2.9" (SPI) | `CS 5 / DC 21 / RST 22 / DIN 23 / CLK 18` | FULL | `ramPointer` 4736 = full 296×128 frame, `powerStatus` On (test: `esp32-epaper`) |
| Nokia 5110 (PCD8544, SPI) | `SCE 5 / RST 21 / DC 22 / DIN 23 / CLK 18` | FULL | `fillPercent` 100 after the firmware fill (test: `esp32-n5110`) |
| 7-segment digit (direct drive) | `A..G → GPIO12..18`, `COM.1 → GND` | FULL | live `digitSegments[0]` = A..G **true**, DP false, steady across the run (test: `esp32-displays`) |
| TM1637 4-digit (bit-banged CLK/DIO) | `CLK → GPIO22`, `DIO → GPIO23`, `3V3/GND` | FULL | live `digits` = `[0x3F,0x06,0x5B,0x4F]` ('0','1','2','3') — exact after `0x40`/`0xC0`/`0x8F`, on every sample (test: `esp32-displays`) |
| NeoPixel matrix/ring (WS2812) | `DIN → GPIO4`, `Adafruit_NeoPixel(8,4,NEO_GRB+NEO_KHZ800)` | **PARTIAL (engine)** | model `pixels` stays `[]`: Adafruit transmits over RMT and the engine ends a TX after **one symbol** — the tap returns `words=1` per `show()` (237 shows → 237 words). Runner side is ready (`rmt-neopixel.ts`, 8 unit tests; flat-word tap shape normalized) — needs owner ask P3 |
| HC-SR04 ultrasonic | `TRIG → GPIO5`, `ECHO → GPIO18`, `attrs.distance=25` | **PARTIAL** | `pulseIn(18, HIGH)` 0 µs before the fix, 245 µs after → 4.2 cm; with a measured steps/µs calibration 3097 / 2188 µs (53 / 38 cm) — the ratio drifts with guest workload, so no stable distance |

HC-SR04 is the one engine-limited component: `esp32-emu`
`pollGpioChanges()` returns `[{pin, level}]` **without timestamps**, so both
edges of a 10–12 µs TRIG pulse carry the same poll stamp (width 0 µs) and
the ECHO window can only be scaled by a guessed steps/µs ratio. Fixed what
the frontend owns (`openhw-studio-emulator` `4119e2d`: accept a 0-width
trigger as "width unknown", scale the echo through the
`_boardCyclesPerUs` service instead of hard-coded AVR 16). Accurate
pulse-width components on ESP32 (HC-SR04, IR decode, servo input) stay
PARTIAL until the engine exposes a per-edge timestamp/cycle counter —
owner ask.

**Interaction timing (cost three red cells before it was named).** Every
component UI renders with `pointer-events: none` until React `isRunning`
flips, and that flip can land before the guest has booted. A DOM click in that
window hits the canvas, so the model never sees the event and the cell reads
"the component does nothing". Both input specs now gate on
`OpenHWE2E.snapshot()`: `running` **and** the sketch's readiness needle in
`serialText` (new e2e-only field) **and** the target element's computed
`pointer-events !== 'none'`. No fixed sleeps, no retries of the whole circuit.

**ADC pin ids.** On the DevKit shell the ADC nets are addressed as
`GPIO34`/`GPIO35` in wires; a bare `34` endpoint does not land on the injected
net, so `analogRead` stays at its 2048 default and the component looks dead
while its model is fine.

## Raspberry Pi 3 B+ / 4 B (rp4a) / 5 — Pyodide peripheral boards (2026-11-28)

Three board shells run **real CPython (Pyodide 314.0.8) in the worker**,
importing the mirrored `py/` shims and calling deterministic JS peripheral
models. Component: `openhw-studio-emulator/src/components/PI{3,4,5}/` plus the
canonical rp4a alias `RP4A/` (types `openhw-pi3`/**`openhw-rp4a`**/`openhw-pi5`;
`openhw-pi4` remains a working backward-compatible alias of `openhw-rp4a`;
labels `Raspberry Pi … (Pyodide / rp4a)` for the canonical Pi 4,
`group: Boards`, copied 40-pin ESP32 header map). Family `pi3`/`rp4a`/`pi5`
in `src/worker/boards-registry.ts` → `runners/rpi-pyodide-runner.ts` →
`pyodide`. All three mirror the engine bytes from the owner's
`sperte/rpi-pyodide` (`src/engines/pyodide/` + `public/vendor/board-engines/pyodide/`,
provenance in `src/engines/pyodide/README.md`); the Pyodide runtime itself is
loaded through `importEngine`, not vendored.

**Honest boundary:** there is **no Linux kernel, no ARM CPU, no boot and no C
device drivers**. Time is virtual (fast-forward), not wall-clock. The model
provides peripheral APIs and deterministic device behaviour only — see
`src/engines/pyodide/FIDELITY.md` and the `no-linux-arm-emulation` /
`virtual-time-only` limits in the registry.

### Protocol cells (2026-11-28, expanded)

| Protocol | Host component | Guest API | Verdict (all three boards) | Cell |
|---|---|---|---|---|
| GPIO out | `openhw-led` | `RPi.GPIO.output` | FULL — LED `illuminated=true`, A=3.3 V | `rpi-boards` |
| I2C | `openhw-ssd1306-oled` + engine EEPROM 0x50 | `smbus.write_i2c_block_data` / `read_i2c_block_data` | FULL — host VRAM 1024 bytes lit (rx=1082); guest EEPROM roundtrip | `rpi-boards` |
| SPI | `openhw-max7219` | `spidev.xfer` | FULL — host matrix `[0xFF × 8]` | `rpi-boards` |
| PWM | `openhw-servo` | `GPIO.PWM(19, 50).start(7.5)` | FULL — 1500 µs pulse → host angle ≈ 92.7°; per-board pin policy also asserted | `rpi-boards` + `rpi-protocols` |
| ADC | `openhw-potentiometer` (pin 1 = 3V3, 2 = GND, SIG → `pi:5`) | `gpiozero.MCP3008.read()` / `rpi_sim.analog.adc_convert()` | FULL — host value 50→80 % changed SAR code 0→205; MNA sample/hold settled to 0.66 V; guest clock advanced 11 us (BCM) / 7 us (RP1) = acquisition + (bits+1) SAR periods | `rpi-protocols` |
| UART | `openhw-usb-device` (host serial sink) + `SERIAL_INPUT` | `rpi_sim.uart.UART.write/read/readline` | FULL — 9600 8N1 (1041.6667 us/bit), guest `HI-PI` → host `rxCount=5`/`lastEcho=HI-PI` in 5208 us; host `AB\n` → exact guest read; 20 bytes into 16-byte RX FIFO → `OV:16:4:0` | `rpi-protocols` |
| 1-Wire | `openhw-ds18b20` | timed `w1_gpio.read_temp_timed` | FULL — guest drives reset/write/read GPIO edges, host supplies presence + scratchpad bits; 480 us reset, 240 us presence, 15 us read sampling; decoded 22.5→37.5 °C | `rpi-protocols` |
| DHT22 | `openhw-dht22` | `Adafruit_DHT.read_timed(22, 27)` | FULL — guest drives 18 ms start pulse, host supplies 80 us response + 26/70 us data bits at exact virtual times; guest decodes 50→66 % RH / 23.5→31.5 °C from measured edges | `rpi-protocols` |
| NeoPixel | `openhw-neopixel-matrix` | `Adafruit_NeoPixel.fill/show` | FULL — host framebuffer `[0xFF0000 × 4]` | `rpi-protocols` |
| Camera | `openhw-camera-module` (host frame input) | `picamera2.capture_array()` / `capture_file()` | FULL — host 2×2 RGB frame `[FF0000,00FF00,0000FF,FFFF00]` → guest 12 bytes / checksum 1275, host `framePixels=4`, `checksum=1275`, `captures>=1`; no internal test pattern when a host frame is wired | `rpi-protocols` |

**Per-board ADC/electrical difference:** `RPI_ELEC` from guest
`_bridge.snapshot().electrical` reports `2:1800` (ViH 2.0 V, 1.8 kΩ pull) on
Pi 3/4 and `2.1:50000` (ViH 2.1 V, 50 kΩ pull, RP1) on Pi 5. The runner also
publishes these facts as `rpiAdc` metadata on a full-state analogue endpoint
(`bits` 10 vs 12, `channels["5"].raw`) so the translation is visible in host
telemetry.

**Capability claims in `boards-registry.ts`:** `digital-gpio`, `analog-adc`,
`uart`, `onewire`, `i2c-target`, `spi-target`, `pwm`. DHT22, NeoPixel and
camera are proved by cells but have no capability-vocabulary need code
(`dht-neopixel-no-cap-code` limit); WiFi/LAN, real OS threads and hardware IRQs
are **not** claimed. All four previously open limits are closed with cells:
SAR timing, framed UART/FIFO timing, bit-level 1-Wire/DHT waveforms and a host
camera frame source. `timed-protocol-model` records that these are deterministic
virtual-time models, not measured silicon timing.

Evidence: `tests/e2e/rpi-boards.spec.js` (4 passed: catalog/registry +
GPIO/I2C/SPI/PWM-difference per board) and `tests/e2e/rpi-protocols.spec.js`
(3 passed, 0 skips: timed ADC/UART/1-Wire/DHT + host camera per board).
Both specs run serially (`--workers=1`), `TMPDIR=$PWD/.tmp-vitest`. The cells
assert host telemetry (LED VRAM, matrix, pot value, USB echo, sensor state,
pixel frame, servo angle) and guest-side readbacks — never a guest "OK" print
alone. Existing ESP32 runners are untouched.

### Engine selector — Pyodide vs unkernel (2026-11-29, approach A)

| Family | Engine menu | `attrs.engine` persisted | Actually runs | Verdict | Cell |
|---|---|---|---|---|---|
| `pi3`, `rp4a`, `pi5` | Pyodide (default) + unkernel (real Linux profile) | yes, both values, switchable back | Pyodide peripheral model **or** Debian aarch64 in WASM | FULL for both engines — GPIO→LED host truth proved on all three slots | `pi-unkernel.spec.js` (3 board cells + 2 unchanged-path cells) |
| `rp4b` | none — fixed sbc-emu Linux identity | n/a | sbc-emu | FULL (unchanged) | `component-context-menu` + `sbcemu-rp4b` + `pi-unkernel` |

**What unkernel is:** a **generic aarch64 Linux profile** occupying a Pi
board slot. It boots `d633e65`'s patched UP kernel bundle and Debian 13.7
(read-only erofs) in the worker SDK (`unkernel/web` export shape, committed
under `public/vendor/board-engines/unkernel/sdk/`), with a prepared data disk
carrying CPython 3.13 + `python3-libgpiod`. The editor's Python is executed
by the guest, not a JS shim: `gpiod.Chip('/dev/gpiochip0')
.request_lines({17: …}).set_value(17, Value.ACTIVE)` reaches the kernel's
`synchronous` `wasm_driver_gpio_set` import and the runner samples that line
into the wired LED model (3.3 V, illuminated). Pyodide is untouched; there is
no fallback for this selection — a boot failure is reported on serial.

**Honest boundary:** no device tree, BCM/RP1 SoC, VC4/DRM, RPi OS line
numbering, IRQ edges, I2C/SPI clock stretching or electrical timing. The
GPIO/I2C/SPI/PWM/ADC devices are synthetic chardevs; only the **GPIO** hook is
currently bridged to host component models (the other four are wired to the
kernel with defaults, `PARTIAL`). `gpiozero` 1.6.2 has no gpiod pin factory
(`BadPinFactory`); use `gpiod` directly. Assets are ~106 MB and the worker
needs JSPI. Details: `src/engines/unkernel/{README,PROVENANCE}.md`.
The updated `pi-engine-selector.spec.js` asserts this contract (menu wording,
`engine:'unkernel'`, `wired:true`, real Debian boot, saved `diagram.json`).
`docs/pi-engine-selector.md` and the UI strings are still approach B and are
owned by another agent; they are not the current contract.

### Authoritative board × engine e2e matrix (2026-12-01, uncommitted)

`tests/e2e/pi-full-matrix.spec.js` — `TMPDIR/TEMP/TMP=$PWD/.tmp-vitest`,
`--workers=1`: **7 passed / 18 skipped / 0 failed**. Every cell runs one live
WebUI circuit and reads host truth (component telemetry, host-injected bytes
read back by the guest, or `window.__simPaceByBoard`). No guest "OK" print is
accepted alone.

| Board / engine | GPIO LED + button | I2C OLED | I2C EEPROM | SPI MAX7219 (rp4b: 74HC595) | ADC pot | PWM servo | UART round-trip | Speed pill |
|---|---|---|---|---|---|---|---|---|
| pi3 / Pyodide | FULL (`led1` illuminated, `btn1` pressed, guest `PIF_BTN_PRESSED`) | FULL (1024 VRAM bytes lit, i2cRx>0) | FULL (0x50 write/read `[AA,BB]`) | FULL (`matrix[0]=0xFF`) | FULL (pot 80 → `PIF_ADC1:512`) | FULL (`targetAngle=92.72°`) | FULL (`PIF_UART_RX:PIF_UI_7719`) | FULL — **132%**, virtual script clock |
| rp4a / Pyodide | FULL | FULL | FULL | FULL | FULL | FULL | FULL | FULL — **200%**, guest/wall 979/602 ms (virtual) |
| pi5 / Pyodide | FULL | FULL | FULL | FULL | FULL | FULL | FULL | FULL — **181%**, guest/wall 539/438 ms (virtual) |
| pi3 / unkernel | FULL (live LED 3.3 V while guest holds line 17; button → guest `Value.ACTIVE`) | SKIP | SKIP | SKIP | SKIP | SKIP | FULL (`PIF_UK_READ:PIF_UI_7719`) | SKIP |
| rp4a / unkernel | FULL | SKIP | SKIP | SKIP | SKIP | SKIP | FULL | SKIP |
| pi5 / unkernel | FULL | SKIP | SKIP | SKIP | SKIP | SKIP | FULL | SKIP |
| rp4b / sbc-emu | FULL (`led1` on; host `btn1` held; guest `PIF_SBC_BTN=1`) | FULL (16 VRAM bytes lit via `guestbus i2cw`) | SKIP | FULL via **74HC595** `storageReg=129` (MAX7219 has no guest helper) | FULL (`in_voltage5_raw=205`, pot 80) | SKIP | FULL (`PIF_SBC_DONE=PIF_UI_7719`) | FULL — **187%**, 0.8 MIPS, real guest clock |

Measured speed numbers above are from the final serial run of the matrix
(log: `.tmp-vitest/pi-logs/full-matrix-current.log`); earlier warm runs in the
same session gave pi3 193–252%, rp4a 128–235%, pi5 172–239%, rp4b 19–246%.
The pill now labels Pyodide rows **virtual** (script-advanced clock, not
real-time speed) and sbc-emu rows **real guest clock**; those labels are part
of the assertion (`waitForSpeed`).

Skip reasons are exact and carried in the spec's `test.skip` titles:
- unkernel I2C/SPI/ADC/PWM: only the **GPIO** hook is bridged to host
  component models; the other chardevs use default host behaviour
  (`docs/pi-unkernel.md:32-34`).
- unkernel speed pill: `stepBudget()` returns 0, so `simTimeMs`/EMA stay 0
  (`src/worker/runners/unkernel-runner.ts:185`); measured `simMs=0, ema=0` on
  all three slots.
- rp4b MAX7219 / EEPROM / PWM: no guest helper or host hook for those chips
  (`sbcemu-components.spec.js:234-247`, `SKIP_CASES` lines 360, 389, 205-232).

**Open blockers found (not fixed here — no runner/source/UI edits):**
1. UI is still approach B: `ComponentContextMenu.jsx:83-84` renders badge
   `NOT WIRED` and note "experimental · not wired — no browser SDK bundle /
   host bridge here; Pyodide still runs"; `SimulatorPage.jsx:5401` renders
   "unkernel engine selected — experimental / not wired." Evidence:
   `pi-engine-selector.spec.js --workers=1` → **3 failed / 1 passed**, each
   failing at `expect(un).not.toMatch(/NOT WIRED|not wired/i)`. The resolver
   and a real Debian boot already pass (rp4b cell + `pi-unkernel.spec.js`).
2. unkernel host LED is illuminated while the guest holds line 17 high, but
   the **final** verdict snapshot after a button interaction shows A=0 /
   `pinToggles.A=1` on all three slots (`liveLed:true, finalLed:false` in
   every unkernel cell). Runner re-publish issue; reported, not patched.
3. Pre-existing UI-only React warnings (Invalid DOM property `font-size` /
   `font-family` in `Tb6612fngUI`, unique `key` prop in `CanvasSceneLayer`,
   Monaco init / DNS errors) are filtered **by exact first line** in the
   Pi e2e specs; every other console/page error still fails a cell.

## Raspberry Pi 4 B (rp4b) — Linux on sbc-emu WASM (opt-in, 2026-11-28)

A **second, opt-in Pi 4 mode**, deliberately distinct from rp4a/Pyodide:
type `openhw-rp4b` (`RP4B/` manifest, label `Raspberry Pi 4 B (Linux sbc-emu / rp4b)`)
→ family `rp4b` → `runners/sbcemu-runner.ts` → engine `sbc-emu`. No Pi 3 / Pi 5
sbc-emu modes exist. Engine bytes are pinned in `src/engines/sbc-emu/` and
mirrored byte-for-byte into `public/vendor/board-engines/sbc-emu/` and
`public/wasm/sbc-emu/` (SHA-256 and BSD-3/GPL provenance in that folder).

| Protocol | Host component | Guest action | Verdict | Cell / evidence |
|---|---|---|---|---|
| Serial boot | — | shell writes `RP4B_BOOT_OK > /dev/ttyAMA0` | FULL — needle in 3.9 s from a 15 MB snapshot (no 160 s cold boot) | `sbcemu-rp4b` |
| GPIO17 out | `openhw-led` | sysfs `gpio529` (base 512 + BCM 17) set to 1 | FULL — host LED telemetry `illuminated=true`, guest reads back `RP4B_GPIO_HI=1` | `sbcemu-rp4b` |
| GPIO27 in | `openhw-pushbutton` (`press`) | sysfs `gpio539` direction=in | FULL — guest reads host press via `sbc_gpio_input`; needle `RP4B_BTN=1` | `sbcemu-rp4b` |
| BME280 I2C | `openhw-bmp180-breakout` (`temperature-change`) | `cat /sys/bus/iio/devices/iio:device0/in_temp_input` | FULL — host 25→31 °C → guest 25000→31000 milli °C | `sbcemu-rp4b` |
| MCP3008 SPI | `openhw-potentiometer` (`input 80`) | `cat .../iio:device1/in_voltage5_raw` | FULL — host wiper change → guest raw 512→205 (>100 delta) | `sbcemu-rp4b` |
| SD/disk | repo-pinned 32 MiB FAT `rp4b-sd.img` | `mount -t vfat /dev/mmcblk0 /mnt/sd` | FULL — guest prints `RP4B_SD=RP4B_SD_OK` from `HELLO.TXT` | `sbcemu-rp4b` |

`RP4B_PERF` from the same run: `bootMs=4210`, `guestPerWall=2.670`,
`[SBCSTAT insns=1325901103 simNs=5695613171 mips=660.53]` (burst at restore),
steady-state shell ~1 MIPS. This is **not** a Pyodide replacement: rp4a has no
Linux/ARM/boot and fast-forwards virtual time; rp4b runs a real guest whose
clock paces the wall. See `docs/sbc-emu-rp4b.md`. Evidence:
`tests/e2e/sbcemu-rp4b.spec.js` — 2 passed, 0 skipped, `--workers=1`,
`TMPDIR=$PWD/.tmp-vitest`, and `rpi-boards.spec.js` (12 with
board-file-extension) still green with the alias. Guest writes stay in
sbc-emu's in-memory disk overlay: upstream `a881bf5` has no `sbc_save` /
overlay-export C ABI, so OPFS persistence is **blocked**, not claimed
(`docs/sbc-emu-rp4b.md`). Pi 3 was never started upstream and there is no
BCM2712/RP1 Pi 5 machine; both remain Pyodide-only.

### Component sweep (2026-11-29): 141 manifests inventoried

`tests/e2e/sbcemu-components.spec.js` boots rp4b per reachable family and reads
host component telemetry after Linux sysfs GPIO / IIO activity. Runner now
samples/injects **arbitrary** GPIO pins, not only 17/27.

| family | green types | value / reason for the rest |
|---|---|---|
| GPIO out | `rgb-led`, `relay-module`, `stepper-motor`, `motor-driver` | FULL — host `r/g/b`, `energised`, `angle`, `active` changed by guest sysfs writes |
| GPIO in | `pushbutton`, `slide-switch` | FULL — host press/switch state → guest `gpioN` read 1 |
| ADC | `potentiometer`, `slide-potentiometer`, `ldr-module`, `soil-moisture-sensor`, `mq2-gas-sensor`, `raindrop-pad`, `analog-joystick`, `ntc-temperature-sensor`, `ntc-thermistor` | FULL — guest MCP3008 `in_voltageN_raw` > 0 with host model value set |
| BME280 I2C | `bmp180-breakout`, `dht22` | FULL — host temp → guest IIO 25000→31000 |
| Generic I2C | `ssd1306-oled`, `ds1307-rtc` | FULL — guest i2c helper writes VRAM (24 RX bytes) and reads host datetime bytes |
| Generic SPI | `74hc595` | FULL — guest spidev0.1 writes 0x81, CE edge latches `storageReg=129` |
| Boards/variants (39) | none | NONE — nested CPU/engine required; rp4b only bridges four host hooks |
| Logic (15) | none | NONE — no logic solver; only GPIO level publication |
| Protocol/frame (37) | none | NONE — no generic I2C reply or PWM hook; BusyBox guest has no spidev/i2c-dev |
| Passive/visual (14) | none | NONE — no current/resistance/coil-rail hook |
| Timing (6) | none | NONE — no microsecond edge-capture hook (incl. DS18B20 1-Wire) |
| Analogue untested (7) | none | PENDING — reachable via `sbc_set_adc` but no cell added; explicitly not claimed |

Evidence: 20 component cells passed; 121 `test.skip` cells each carry the
exact engine/ABI reason (39 boards, 34 protocol, 15 logic, 14 passive,
12 other, 6 timing, 1 analogue-needs-pad); no cell was weakened.
Clone commit `7ea9187` adds generic I2C/SPI/GPIO-edge/UART exports and a
`spidev@1` DT node; WASM `2eeef979…`, snapshot `70289434…`, byte checks green.
PWM/1-Wire remain blocked on real µs timing (no PWM peripheral model).
Speed: boot 4708/8006 ms before vs 3643/4124 ms after lazy SD fetch and
12 ms ticks; guest/wall 2.64→2.66 and insns/s ~660 MIPS unchanged. See `docs/sbc-emu-rp4b.md`.

## micro:bit v2 / Retro (survey-verified 2026-10-09; re-swept 2026-10-20)

**Engine bytes (micro:bit):** repo-pinned `public/vendor/board-engines/microbit/` + `src/worker/engines/microbit/` + `public/wasm/nrf52833_periph_wasm_bg.wasm` — glue `5ba8007f` + wasm `ec355ec4` (md5; sha256 pinned in `tests/unit/worker/microbit-engine-pair.test.mjs`), **ONE** pair, byte-equal to the owner's `microbit-v2/demo/pkg` freeze (owner rebuild 2026-11-30 adding the additive owner raw-SMP ABI on top of commit `1748242`). Owner folder verdict 2026-11-30: **SAME** (byte-pair unit test 4/4, now also checks the three `ble_owner_smp_*` exports). Refresh recipe: `public/vendor/board-engines/microbit/README.md`.

**Engine bytes (Retro):** repo-pinned `public/vendor/board-engines/8086emu/multi_cpu_emu.js` + `public/wasm/multi_cpu_emu_bg.wasm` — glue `9832e032` + wasm `fa53c0f2`, **ONE** pair, byte-equal to the npm package `8086emu@1.5.1` and to the owner's `~/Documents/8086/pkg`. Owner folder verdict 2026-10-20: **SAME**. Refresh recipe: `public/vendor/board-engines/8086emu/README.md`.

| Board | UART | I2C | SPI | ADC | DMA | GPIO | Button/Touch | Display | RTC | NVS/EEPROM | MicroPython | I2S | 1-Wire |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| openhw-microbit-v2 | FULL (TX + RX: microbit-cells → `HELLO` (the host saw the byte) and microbit-uart-rx → `UART_RX_READY` + `RX:<hex>` — the host's injected byte came back out of the guest over UARTE0) | FULL (fixed bin: microbit-cells → `OLED:OK` + `updateCount` > 0; **MicroPython: microbit-mp-i2c** → guest `i2c.write(0x3c, …)` lights the host SSD1306 — bare `MP_I2C_INIT`/`MP_I2C_PIXELS`, `displayOn:true`, `updateCount:8`, `vramFillPercentage:12.5` — `pass:true`, `reasons:[]`) | FULL (fixed bin: microbit-cells → `S3RX:OK` loopback; **MicroPython: microbit-mp-spi** → a `main.py` bit-bangs DIN/CLK/CS and drives a host MAX7219 — bare `MP_SPI_BITBANG_DRAWN`, `spiRxBytes:14`, `matrix:[126,48,0,0,0,0,0,0]`, `shutdown:false`, `scanLimit:7`. **MicroPython high-level: microbit-mp-spi-hl** → `spi.init()` + `spi.write(bytes([...]))` on SPIM2 completes and the host MAX7219 records `spiTxBytes:14`, `lastFrame:[12,1,9,0,11,7,10,8,15,0,1,126,2,48]`, `matrix:[126,48,0,0,0,0,0,0]`, `shutdown:false`, `pass:true`, `reasons:[]`) | FULL via fixed bin (microbit-saadc → `MB_SAADC:1877` / `MB_SAADC:683`); **MicroPython ADC is GREEN: microbit-mp-adc** → host pot 50 % (1650 mV → 1877 counts) and board attr `adcMv:600` (683 counts) reach guest CH0.PSELP / per-channel RESULT latch and the CODAL DMA buffer; guest prints `MP_ADC: 117` and `MP_ADC: 42` (counts/16), `pass:true`, `reasons:[]` | PARTIAL (the engine's EASYDMA pumps run on every path that uses them (UARTE/TWIM/SPIM/SAADC), but there is **no mem-to-mem cell** — no spec asserts a DMA transfer, only that the DMA-driven peripherals work) | PARTIAL (button-A proven (microbit-cells → `BTN_A_REL`); the generic `digitalRead` path is unproven; the PWM0 readback gear is proven (microbit-pwm → `PWM_SEQ:250` + the LED telemetry `illuminated: true`)) | PARTIAL (button-A FULL — microbit-cells → `BTN_A_REL`: the engine reports the edge and the host drives the press; capacitive touch unproven — the nRF52833's capacitive front end is not modelled) | PARTIAL (OLED FULL — microbit-cells → `OLED:OK` + `updateCount` > 0; the 5×7 LED matrix is observed in the board telemetry (`matrixLit`); SPI displays are not proven on this board) | NONE (no RTC on the die; time comes from the low-power timer). **TEMP is GREEN via MicroPython**: microbit-mp-temp proves `temperature()` prints 0 and 40 for board `tempC` 0/40 through `temp_set_celsius`; the aspirational fixed-bin `temp_nrf.bin` cell stays skipped because no such image exists in the owner `blinky/*.bin` set | FULL for MicroPython filesystem: **microbit-mp-fs** proves `open('mylib.py','w')` persists through NVMC AND-only flash programming + lazy page erase + SD flash SVCs; guest prints `LIST ['mylib.py']` then `42` from the imported module, `pass:true`, `reasons:[]`. The fixed-bin NVS cell stays skipped (no owner `nvs_nrf.bin`); QSPI flash is untouched by MBFS. | PARTIAL→FULL for the language pipeline, with per-peripheral detail below: `microbit-micropython` (REPL + LED + matrix, `pass:true`/`reasons:[]`), `microbit-mp-i2c` (host OLED), `microbit-mp-spi` (host MAX7219 via GPIO bit-bang; high-level `spi.write()` blocked), `microbit-mp-temp` (0 C / 40 C). Also green: `microbit-mp-adc` (host-injected counts), `microbit-mp-fs` (write/list/import), `microbit-mp-spi-hl` (high-level SPIM2 → host MAX7219). BLE: **microbit-ble** (fixed bin), **microbit-ble-bumble** (opt-in real Bumble air; GATT read 87, write [90], pairing/RSSI, `overAir:true`), **microbit-ble-phy** (host path loss 57 dB -> RSSI −57, bond keys 58 B), **microbit-nvs** (unskipped; flash word 0xCAFEBABE). MicroPython BLE stays blocked: v2.0.0-beta.5 boots to REPL but `import bluetooth` raises ImportError; CircuitPython 10.3.2/11.0.0-beta.0 ship `_bleio` but never reach a REPL in this engine (URLs/offsets in `microbit-mp-ble.spec.js`). Two-device air proof: **microbit-ble-multidev** (two boards, one bridge, both GAP/GATT host truth). Limits: one pinned v1.18 image + one script per run, ~1.8 min cell (18M boot instructions at 20K/tick), no user-module imports proven; fixed-bin cells unchanged | FULL (microbit-i2s unskipped with owner `blinky/i2s_nrf.bin` (md5 `988bbbf9`): guest prints `I2S:OK`, host board telemetry `i2sTxWords` > 0; runner's pumpSysExtras now performs the owner driver handshake — patterned RX `0x10..0x17` + RAM mailbox `0x20003000` release. **NFC is also FULL**: microbit-nfc with owner `blinky/nfct_nrf.bin` (md5 `40f386c8`) prints `NFC:OK`/`NFCT:OK`, `nfcTxFrames` > 0, driver supplies the `RESP` RX frame) | NONE (no cell — the nRF52833 has no 1-Wire peripheral; a bit-banged 1-Wire over P0-P2 would need a cell) |

Specs (micro:bit): microbit-cells (5 cases — `HELLO`, `BLINK`, `OLED:OK`, `S3RX:OK`, `BTN_A_REL`), microbit-uart-rx, microbit-saadc, microbit-pwm (owner P164 readback gear), microbit-micropython (`main.py` over the real MP REPL → host LED + LED matrix), microbit-mp-i2c (host OLED), microbit-mp-spi (host MAX7219 via GPIO bit-bang), microbit-mp-temp (0 C / 40 C), microbit-i2s + microbit-nfc (**unskipped** with the owner `i2s_nrf.bin` / `nfct_nrf.bin` images and runner driver handshakes), microbit-nvs + fixed-bin microbit-temp (**still skipped**, with exact engine/no-image reasons in-file), microbit-ble-multidev (**TWO boards, one owner Bumble air bridge: both `B:ALL-OK`, both overAir:true with GATT read 87 / write [90], two bridge `connection open` lines**), microbit-ble-bumble (real SMP bond keys), microbit-ble-multipath (two-ray RSSI). microbit-mp-ble stays skipped: v2.0.0-beta.5 boots to REPL but `import bluetooth` raises ImportError; CircuitPython 10.3.2/11.0.0-beta.0 ship `_bleio` but never reach a REPL in this engine (exact URLs + offsets in the spec).

**MicroPython mechanics (micro:bit):** the board's `env: 'micropython'` attr plus a non-empty `main.py` produces the `PYSCRIPT:` sentinel in `boardLoopPrologue.js`; `simulation.worker.ts` splits it into `pyScript` + empty firmware. `microbit-runner.ts` then boots `public/firmware/microbit/micropython-microbit-v2.1.2.hex` (byte-equal to the owner `microbit-v2/demo/firmware` image), registers QSPI flash + the vendored TWIM1 parts models (`src/engines/microbit/{kl27,lsm303}.ts`), applies the owner MBR→app reset recipe, and types chunked `exec()` lines into the live REPL once the prompt appears. Engine glue/wasm bytes were refreshed 2026-11-30 from the owner's additive raw-SMP ABI rebuild (`5ba8007f` + `ec355ec4`, byte-pair unit test 4/4); the hex is a firmware image, not an engine pair. The WDT/sleep/QSPI pump from the old "DRAFT" note is now live **only on the MicroPython path**; fixed-bin cells keep their original budget and pumps. Owner bench driver handshakes were added for the two newly unskipped fixed-bin cells: I2S patterned RX + mailbox release, and NFCT peer TX/`RESP` completion (microbit-runner.ts `pumpSysExtras`). `chunkExecLines` now groups indented blocks so multi-function MP scripts survive REPL chunking.

| Board | UART | GPIO | GPIO-in | Bit-bang (I2C/SPI/PWM/SD) | ADC | MicroPython |
|---|---|---|---|---|---|---|
| openhw-8086 | FULL (TX + RX-echo: retro-boards → `HELLO_R86`; retro-rx-echo → `RXECHO_RDY` + the echoed `Q` — the host's injected byte came back out of the guest's 8251) | FULL (retro-gpio → the host's LED lit from the guest's port write) | FULL (retro-gpio-in → `SW86`: the host's slide-switch reached the 8086 PPI PA0) | NONE (capable — the engine exposes the whole port/pin model, but no spec drives a bit-banged I2C/SPI/PWM/SD transaction on this board) | ABSENT (the engine's ADC is a stub that returns NaN — `adc_get`/`adc_set` in the 8086emu glue carry no conversion) | ABSENT (asm only — the retro boards run hand-written .asm, there is no MicroPython port) |
| openhw-8088 | FULL (retro-boards → `HELLO_R88` (console TX); retro-8088-gpio → `RX88_RDY` + the echoed `Z`: the host's injected byte came back out of the 8088's 8251 — the earlier "8086 only" note was stale) | FULL (retro-8088-gpio → the host's LED lit from the guest's port write — the earlier "inject exists, no cell" note was stale) | FULL (retro-8088-gpio → `SW88`: the host's slide-switch reached the 8088 PPI PA) | NONE (capable — no bit-bang cell exists on this board) | ABSENT (ADC stub, as on the 8086) | ABSENT (asm only) |
| openhw-8085 | FULL (retro-boards → `HELLO_R85`) | FULL (retro-gpio → the host's LED lit from the guest's port write) | FULL (retro-gpio-in2 → the host's slide-switch reached the 8085 PPI input latch) | NONE (capable — no bit-bang cell exists on this board) | ABSENT (ADC stub) | ABSENT (asm only) |
| openhw-8051 | FULL (retro-boards → `HELLO_R51`) | PARTIAL (LOW-sink only — retro-gpio → the 8051 quasi-bidirectional port drives LOW; the HIGH side is the pull-up, so a HIGH-drive cell does not exist) | FULL (retro-gpio-in2 → the host's slide-switch reached the 8051 P1/P2) | NONE (capable — no bit-bang cell exists on this board) | ABSENT (ADC stub) | ABSENT (asm only) |
| openhw-6502 | FULL (retro-boards → `Hi` on the console) | FULL (retro-gpio → the host's LED lit from the guest's port write) | FULL (retro-gpio-in2 → the host's slide-switch reached the 6502 VIA pins) | NONE (capable — no bit-bang cell exists on this board) | ABSENT (ADC stub) | ABSENT (asm only) |
| openhw-z80 | FULL (retro-boards → `Hi` on the console) | FULL (retro-gpio → the host's LED lit from the guest's port write) | FULL (retro-gpio-in2 → the host's slide-switch reached the Z80 kit latch E0h) | NONE (capable — no bit-bang cell exists on this board) | ABSENT (ADC stub) | ABSENT (asm only) |
| openhw-rv32 | FULL (retro-boards → `Hi` on the console) | ABSENT (no GPIO model — the engine's rv32 core has no port model) | ABSENT (no GPIO model) | ABSENT (no GPIO model, so nothing can be bit-banged) | ABSENT (ADC stub) | ABSENT (asm only) |

Specs (retro): retro-boards (7 console cells), retro-gpio (+in), retro-gpio-in (8086 PPI PA0), retro-gpio-in2 (8085 / 8051 / 6502 / Z80 GPIO-in), retro-rx-echo (8086 8251 echo), retro-8088-gpio (8088 LED / PPI PA / 8251 echo), retro-pit (8086 8253 ch0 → IRQ0), retro-ctc (Z80 CTC ch0 → IM1), retro-via (6502 VIA T1 → IRQ), retro-8051-timer (8051 Timer0 → vector 000Bh), known-gaps (the 8051 HIGH-float gap is asserted there, not silently).

Real-system chips with **no** proof yet (all NONE): the 8086 PIC / 8237 DMA (the XT needs 8253+8259+8237 for anything beyond polling loops — the engine exposes `dma_status`, `public/vendor/board-engines/8086emu/multi_cpu_emu.js:119`, but no cell drives a transfer) and the 8051's full timer/counter array beyond Timer0 mode 1. Real nRF52833 extras: **BLE 5.1 — the engine HAS a full BLE model** (`ble_adv_state`, `ble_smp_*`, `ble_lesc_*`, `ble_complete_*`: `public/vendor/board-engines/microbit/nrf52833_periph_wasm.js:393`ff) but **no cell drives it** and the runner wires no BLE stack → **NONE, not ABSENT** (the earlier "no engine model — needs owner work" note was wrong: the gap is the *cell + runner wiring*, not the engine). NFC is the same shape: the engine models NFCT (`nfct_take_tx`/`nfct_complete_rx`/`nfct_field_present`) and the runner pumps it (microbit-runner.ts:609-654), but the cell is **skipped** until the `nfct_nrf.bin` firmware image lands (microbit-nfc.spec.js:12 `test.describe.skip`) → NONE. USBD stays **ABSENT** — not pinned on the v2 board.

## System, crypto & connectivity blocks (audited 2026-10-09 vs engine inventories)

Same vocabulary. These have no protocol spec today; NONE = capable-or-modeled,
no e2e proof. (Inventories: F1 `stm32 emu blue pill/src/peripherals/`, F4
`stm32-periph-wasm/src/peripherals/`, ESP32 `engine-wasm/src/peripherals/*`,
Pico `Pico-emu/*.c`, runners in `src/worker/runners/`.)

| Family | CRC | TRNG/RNG | HASH/CRYP | Watchdog | EXTI/Interrupts | PWR/Sleep | Backup/NVS | Clocks | Debug |
|---|---|---|---|---|---|---|---|---|---|
| STM32F1 | FULL 2026-10-20 — CRC_DR of 3 words equals the silicon value FB5C7298 on 3 boards (guest MMIO, cell stm32f1-crc; the engine's crc.rs computes the same polynomial) | ABSENT (no RNG silicon) | ABSENT (no hash/cipher accelerator in the STM32F1 die) | PARTIAL 2026-10-20 — IWDG arm/reload/fire proven on 3 boards (cell stm32f1-sys, needle `<TAG>WDG_ARMED` — the guest's ARMED line is the last thing before the core stops, and the runner's host marker `F1WDOG_RST:1` reports the engine's watchdog-reset bus event; the gd32 dice add cell stm32-gd32-core → `GC8WDG_ARMED`); WWDG still unproven (engine wwdg.rs exists) | FULL 2026-10-20 — EXTI_SWIER -> ISR on 3 boards (EXTI_FIRED, cell stm32f1-sys); other IRQs / NVIC priorities unproven | PARTIAL 2026-10-20 — the PVD path is FULL: the guest's PWR->CSR PVDO level follows the engine's MODELED supply voltage (host attr supplyMv -> pwr_set_supply_mv; PVDO=1 below the 2200 mV PLS threshold, 0 above; cell stm32f1-pwr-clk). SLEEP/STOP is NOT reachable: the engine's WFI only parks the core when deliver_irqs is on and the product path leaves it off (engine src/cpu/mod.rs:122, src/cpu/thumb.rs:2136-2148), so the power-mode mirror stays RUN | FULL 2026-10-20 — the BKP_DR1 magic 0xCAFE reads back on 3 boards (cell stm32f1-sys); NVS/flash unproven | FULL 2026-10-20 — the engine's RCC model decodes the guest's clock-tree writes: F1RCC_HZ:32000000 (PLL x4) and F1RCC_HZ:72000000 (PLL x9) on the guest's own CFGR writes, plus the engine's SW->SWS mirror in the CFGR readback and the guest clock advancing in exact delay(2000) quanta (cell stm32f1-pwr-clk) | PARTIAL 2026-10-20 — the guest reads the engine's per-chip debug ID (DBGMCU_IDCODE 0x10016410 on the F103, 0x2BA01477 on the GD32 — cell stm32f1-dbg). The host-side SWD (engine swd.rs: DP/AP, halt/resume/step, watchpoints) and bootloader (bootloader.rs) surfaces exist in the engine but the F1 runner never calls them, so there is NO host-visible debug surface (NO swd_*/bootloader_* call in src/worker/runners/stm32f1-runner.ts) |
| STM32F4 | FULL 2026-10-22 — CRC_DR of 3 words equals the silicon value FB5C7298 on 4 of the 5 dice (cell stm32f4-sysblocks, needles `F4CRC_OK` + `F4CRC_HEX:FB5C7298` + `F4CRC_DEC:4217139864`; the cell's CRC_TYPES list is F407 / F401 / F411 / F407VE — the F429 is not in it, so the F429 CRC cell is still open) | FULL 2026-10-22 — RNG_DR yields distinct nonzero words on the 3 rng:true dice (cell stm32f4-rng, needle `F4RNG_OK`; the model's data-ready flag is RNG_SR bit 6, silicon's is bit 4 — the old 'DRDY never sets' NO-GO was a cell bug). ABSENT on F401/F411 (engine CHIPS table rng:false, node_modules/stm32f4-emu/site/stm32f4.js:76-77) | FULL 2026-10-22 — HASH: SHA-256 + SHA-1 digests vs the published vectors (cell stm32f4-sys, needle `F407HASH_OK`); CRYP: AES-128 ECB vs the FIPS-197 published vector (cell stm32f4-cryp, needle `F4CRYP_OK` — F407 / F407VE / F429, the cryp:true dice). ABSENT on F401/F411 (hash:false / cryp:false, stm32f4.js:76-77) | FULL 2026-10-22 — IWDG arm/reload/fire (cell stm32f4-sys, needle `<TAG>WDG_ARMED`) AND WWDG: the countdown, the EWIF latch, the watchdog reset and the reset-cause word (cell stm32f4-sysblocks, needles `F4WWDG_ARMED` + `F4WWDG_RSTF` + the CSR bit 30 = WWDGRSTF, on all five dice) | PARTIAL 2026-10-20 — EXTI_SWIER → ISR (cell stm32f4-sys, needle `EXTI_FIRED`); other IRQs / NVIC priorities unproven | FULL 2026-10-22 — the PWR CR readback + the host mode marker + a real WFI sleep/wake with the wake-up flag (cell stm32f4-sysblocks, needles `F4PWR_SLEEP` + `F4PWR_WOKE` + `F4PWR_WUF` + `F4PWR_MODE:2`, on all five dice) | PARTIAL 2026-10-20 — RTC_BKP0R backup-domain readback (cell stm32f4-sys, needle `BKP_OK` + `BKP_HEX:CAFE1234`); NVS/flash unproven | FULL 2026-10-22 — the RCC clock tree: the source lock, the SYSCLK switch + the SWS mirror, the prescalers and the bus gates (cell stm32f4-sysblocks, needles `F4CLK_OK` + `F4CLK_CFGR` + `F4CLK_CFGR2` + `F4CLK_AHB1`, on all five dice). The tickMHz divider itself is asserted by cell stm32f4-clock → `F4CLK_DRAWN` (guest-time quanta, no wall-clock claim) | FULL 2026-10-22 — the guest-visible debug surface: the DBGMCU IDCODE + CR mask, the DWT gating rule and the ITM stimulus port (cell stm32f4-sysblocks, needles `F4DBG_ITM_SENT` + `F4DBG_ID:` + `F4DBG_CR:` + `F4DBG_CNT:` + `F4DBG_ITMREADY:1` + `QX7#`, on all five dice). This is the debug PERIPHERAL, not a host-side SWD debugger — the engine still exposes no SWD/OTG debug host to the app |
| AVR | ABSENT (no CRC hardware on the ATmega328P/2560/ATtiny85, and avr8js 0.21.0 models no CRC peripheral — its whole peripheral set is `adc, clock, eeprom, gpio, spi, timer, timer-attiny, twi, usart, usi, watchdog`: `node_modules/avr8js/dist/esm/peripherals/`) | ABSENT (no RNG hardware on the AVR family, none in avr8js) | ABSENT (no crypto accelerator on the AVR; avr8js has none) | PARTIAL (avr-wdt → Uno + Nano, reset mode: the firmware pets the dog, arms it, starves it, and a **second** `AVR_WDT_BOOT` over the emulated serial IS the reboot proof; interrupt mode: `AVRWDT_I_ISR:1` — avr-wdt.spec.js:85-98,130-137. The Mega 2560 WDT vector is not in the file (avr-wdt.spec.js:14) and the ATtiny85's WDTCR≠WDTCSR is deferred (avr-wdt.spec.js:15)) | PARTIAL (avr-mega-periph → `MEGA_EXT_CNT:` **exactly 10** per 10 driven edges — a storm would inflate it, so `==10` is the assertion (avr-mega-periph.spec.js:285-303); avr-nano-periph → `NANO_EXT_CNT:` exactly 10 (avr-nano-periph.spec.js:277-291). The ATtiny85 INT0 path is unproven (the tiny row is the honest-substitution row, avr-tiny-honest.spec.js:6-25); the Timer1-CTC ISR-rate cells (`MEGA_TMR_ISRS:`) prove the TIMER interrupt, not the external pin) | NONE (no cell — avr8js models no sleep/power-down state and the runner has no sleep path; the WDT cell lists "AVR sleep (CPU no-op)" as an honest boundary, avr-wdt.spec.js:15) | FULL (the EEPROM IS the NVS store on AVR: avr-eeprom → `EE_RB:` byte-exact AB/CD readback; the Mega/Nano run a 4 KB backend (`MEGA_EE_RB:`/`NANO_EE_RB:`) and the ATtiny85 a 512-byte one (`TINY_EE_RB:`)) | PARTIAL (avr-mega-periph → `MEGA_FCPU:16000000` + `MEGA_TICKS1024:` inside the Timer1-gate window 14000..17250 (avr-mega-periph.spec.js:319-333); avr-nano-periph → the same `NANO_TICKS1024:` cell; avr-tiny-honest → `TINY_FCPU:` + `TINY_DTMS:` inside 900..1150 (avr-tiny-honest.spec.js:309-320) — the tiny cell proves the clock IDENTITY, not its rate) | ABSENT (no OCD/JTAG/assert model in avr8js and no debug channel in the runner) |
| Pico | ABSENT (no CRC peripheral in the RP2040/RP2350 die) | NONE (ROSC jitter, no cell) | PARTIAL 2026-10-20 (RP2350 SHA-256: the digest engine is real and the canonical SDK flow yields the FIPS vector in a patched build — `patches/pico-m33-sha256-csr-map.patch` (the CSR bit map contradicted silicon AND the RP2350 atomic aliases were collapsed, so the repo bytes still hang in `sha256_wait_valid_blocking()`); ABSENT on RP2040 — no SHA silicon) | PARTIAL 2026-10-20 (M0+ WDT green — unblocked by the Pico `Serial.`→`Serial1.` rewrite fix; M33 WDT engine-side: `reset_runtime_peripherals()` restores the RP2040-format ROM without re-applying `rom_patch_rp2350_arm()`, so the guest dies on the unpatched ROM) | PARTIAL 2026-10-20 (M0+ + M33 GPIO edge interrupts green — cells pico-exti: the guest ISR counts the RISING edges of a GP12→GP13 loopback; the blocker was the IN-latch inject, now reachable via the engine's devtools script path + `patches/pico-in-latch-inject.patch`; other NVIC/priority paths unproven) | NONE (WFI sleep RED on M0+ & M33 — engine-side) | NONE (sdd_eeprom.c) | PARTIAL (arch-clocks: M0+ + M33 green 2026-10-20; clocks.c) | NONE (gdb.c) |
| ESP32 | NONE (the engine computes CRC32 inside its SHA/RMT model; the cell esp32-hash-crc exists on the DevKit (needle `ESP_CRC32:`) but its green verdict belongs to lane/esp32-cov2 — no proof is recorded in this repo yet) | NONE (rng in rmt_rng_math.rs) | NONE (aes+rsa+sha_ecc_key.rs) | NONE (timers.rs MWDT) | NONE (the engine models the GPIO/EXTI matrix; the cell esp32-interrupts exists on the DevKit (needle `EXTI_COUNT:`) but its green verdict belongs to lane/esp32-cov2 — no proof is recorded in this repo yet) | NONE (ULP present, unproven) | NONE (partition_table+NVS) | NONE (clock(s).rs) | NONE (gdb_session) |
| micro:bit v2 | NONE (no cell — the engine only exposes the BLE radio's CRC (`radio_crc32`, `public/vendor/board-engines/microbit/nrf52833_periph_wasm.js:1975`); the nRF52833's own CRCC accelerator is not modelled, so there is nothing to prove yet) | NONE (no cell — the engine has an RNG tap and a die-temp sensor (`temp_set_celsius`, :2277), but the die-temp cell is SKIPPED (microbit-temp.spec.js:14 `test.describe.skip`) and no cell drives the RNG) | ABSENT (the nRF52833's AES/CCM accelerator is not modelled; the glue's crypto helpers are BLE-LE-only (`ble_smp_*`, `ble_lesc_*`) and no cell drives them) | PARTIAL (the MicroPython path pumps WDT-reboot (`is_watchdog_reset_requested` → `cpu.reset_cpu`), WFI sleep/wake (`tick_n` + `has_pending_interrupt`) and QSPI registration each tick — cell `microbit-micropython` boots through them; fixed-bin cells still use the original path, and no cell asserts a specific WDT/QSPI value) | PARTIAL (microbit-cells → `BTN_A_REL`: the engine reports the edge and the **host** observes the press — a GPIOTE edge path is proven; the generic `set_intr_pending` (:2223) / PPI / NVIC paths are not proven by any cell) | NONE (no cell — the engine exposes `power_notify_sleep_enter`/`power_notify_sleep_exit` (:1760) and `power_take_systemoff` (:1783), but the runner does not pump the sleep-wake path (microbit-runner.ts:591), so nothing observes it) | NONE (the NVMC readback cell exists but is **SKIPPED**: it needs the runner's NVMC erase-pump patch AND a fixed `.bin` image that erases a page and writes a magic word (microbit-nvs.spec.js:8 `test.describe.skip`); the engine half exists — `nvmc_complete_erase` (:1696)) | NONE (no cell — the engine ticks via `tick`/`tick_n` (:2288) and the board's time comes from the low-power timer, but no cell measures the guest clock; the nRF52833 has no RTC, and the die-temp cell that would stand in for it is skipped) | ABSENT (no SWD/JTAG/UF2 model — the board runs a fixed `.bin` image) |
| Retro | ABSENT (no CRC in the 8086emu API — the modelled machines are 8086/8088/8085/8051/6502/Z80/rv32 and none of them has a CRC peripheral; the glue's `Emulator` class has no crc entry: `public/vendor/board-engines/8086emu/multi_cpu_emu.js:3-816`) | ABSENT (no RNG export in the 8086emu API) | ABSENT (no crypto export in the 8086emu API) | ABSENT (no watchdog in the 8086emu API; the XT/8086 has no WDT and the 8051 has no watchdog peripheral) | PARTIAL (four timer-IRQ cells are green — 8086 8253 ch0 → INT 8/IRQ0 (retro-pit: the guest's tick counter must reach ≥8 `T` prints, serialNeedle `TTTTTTTT`), Z80 CTC ch0 → IM1 vector 38h (retro-ctc), 6502 VIA T1 → IRQ (retro-via), 8051 Timer0 mode 1 → vector 000Bh (retro-8051-timer); the engine drives them through `set_interrupt_mode` (:602) / `set_ea` (:588) / `via_irq` (:763) / `pit_count` (:405) / `ctc_count` (:68). Still unproven: the 8259 PIC's other IRQ lines and the 8237 DMA — the engine exposes `dma_status` (:119) but no cell drives a transfer) | ABSENT (no sleep/power state in the 8086emu API; the 8085 HLT is not modelled) | ABSENT (no EEPROM/flash NVS for the retro boards — they are RAM-only; the engine does expose an *external* flash/EEPROM window (`flash_region`, :161 — "External Flash/EEPROM window (base, len) if configured" — plus `load_flash` :312 and the DOS `fs_get`), but no cell drives it) | NONE (no cell — the engine exposes `set_clock` (:578) and `rtc_write` (:513) (the PC's RTC), but no cell measures the guest clock or the RTC) | ABSENT (no guest-visible debug port; the engine's `run_bp`/`set_pc` are harness-side, not a debug peripheral) |

Connectivity extras not in the main tables:

| Feature | Status |
|---|---|
| Pico-W CYW43 WiFi traffic | FULL 2026-10-15 — Arduino join + gateway DHCP (STATUS=3 IP=192.168.4.2) via unified gateway :5030; the runner enables CYW43 + the WS pump in pico-runner.ts. Cell: `pico-wifi-gateway` ("Pico W joins AP + DHCP via gateway"). **Engine bytes are repo-pinned** (`src/engines/pico-emu/`, md5 glue `6db7199b` + wasm `c52436a0`) since 2026-11-28 — the old "engine from owner folder (vite alias)" note is stale (an owner-folder alias is a hard build failure in CI). |
| Pico-W LAN (2-board TCP) | FULL 2026-10-20 — STA+STA same room, TCP echo both directions observed (SRV-RX/SRV-ECHOED/CLI-RX). Cell: `pico-wifi-lan`. The v4 DNS is green + asserted here too (`CLI-DNS:1:104.20.23.154`): the static-IP client had NO resolver (no DHCP lease) — it now calls `WiFi.setDNS(192.168.4.1)` (gateway resolver), and the **lease** path is proven separately in `pico-wifi-dns` (see the DNS row). |
| Pico-W v4 DNS (gateway resolver) | FULL 2026-10-20 — **both** resolver paths are proven, and the old "needs the gateway patch on branch `lane/net-dns` (not yet on main)" note was **STALE**. (a) *explicit*: `WiFi.hostByName("example.com")` with the guest's resolver pointed at the gateway — cell `tests/e2e/pico-wifi-dns.spec.js` → `DNS-LINK=3`, `DNS-IP=192.168.4.2`, `DNS-SERVER=192.168.4.1`, `DNS-SERVER2=192.168.4.1`, `DNS-RC=1`, `DNS-RESOLVED=104.20.23.154`. (b) **lease path** (the guest does NOT call `WiFi.setDNS()`): the same spec's second case takes the resolver from the DHCP lease → `DNS-LINK=3`, `DNS-IP=192.168.4.2`, `DNS-SERVER=192.168.4.1` (the resolver the lease carried), `DNS-RC=1`, `DNS-RESOLVED=172.66.147.243` → **2/2 green**, re-run live on 2026-10-20 with the opt-in guard removed. The gateway that advertises it is `openhw-unified-gateway` **main** @ `3f8814b` "DHCP: advertise the gateway resolver (192.168.4.1) as the lease DNS server" (`dhcp.go`: the lease now advertises 192.168.4.1 FIRST and keeps 8.8.8.8 as the secondary fallback) — `git branch --contains 3f8814b` → `main`; the running binary carries it (its DHCP log line is `Offering %s (dns %v)`). The spec's lease case is **no longer opt-in** (the `test.skip(!process.env.DHCP_DNS, …)` guard is gone). Resolver = the gateway's own DNS on 192.168.4.1:53 (gVisor VN DNS, answers through the host resolver) — it lives in the guest's own L2 domain, so no host egress is needed. Packet trace: guest→192.168.4.1:53 → `A 104.20.23.154 A 172.66.147.243`. |
| Pico-W HTTP client | FULL 2026-10-15 — Arduino HTTPClient GET via gateway NAT (10.150.211.85→host :8092): 200 + body exact. Cell: `pico-http-gateway`. |
| F4 HTTP client | FULL 2026-10-15 — owner eth_http.bin via gateway NAT (TCP + GET + 200 + body, byte-exact response); polling firmware (no ethIrq). |
| Pico IPv6 (SLAAC) | PARTIAL 2026-10-15 — RV32 ping6 guest gets gateway RA (RA-OK live, SLAAC addressing works); ICMPv6 echo unproven (guest targets a hardcoded vnet peer, gateway answers NS only for its own addresses). |
| Pico-W SoftAP | FULL 2026-10-20 — guest beginAP + STA join (STA DHCP lease .2) + TCP BOTH directions: AP-terminated (STA→AP-hosted server, `AP-ECHO:HELLO-AP-SERVE` bytes observed) and AP-client→STA-server. AP subnet fixed at .4.1 by the engine (softAPConfig not honored); the .1 collision with the gateway is resolved GATEWAY-side (room-aware .1 arbitration: a room member that claims .4.1 as a soft AP makes the gateway stop answering .1 ARP). Cells: pico-wifi-ap-serve (new, green), pico-wifi-ap (green), pico-wifi-ap2 (green). |
| Pico-ETH W5500 traffic | FULL 2026-10-15 — Arduino Wiznet5500lwIP DORA via unified gateway :5030 (MACRAW sock0, tickMHz 125); the runner board enables + the WS pump in pico-runner.ts. Polled configuration (no IRQ pin). Cell: `pico-eth-gateway` ("Pico-ETH DHCP via gateway MACRAW"). Engine bytes repo-pinned (`src/engines/pico-emu/`) since 2026-10-20. |
| Pico-ETH W6300 traffic | FULL 2026-10-20 (re-verified 2026-12-16) — board attr `ethChip:'w6300'` on `openhw-pico-eth`/`openhw-pico-2-eth` AND dedicated board shells `openhw-pico-w6300` (RP2040) / `openhw-pico-2-w6300` (RP2350-M33): the runner attaches the engine's W6300 board (`_picoemu_board_eth6300` + `_picoemu_w6300_gw_enable`) on the SAME gateway room + 192.168.4.0/24 DHCP pool as CYW43 and the W5500; FQBN wiznet_6300_evb_pico. Arduino `lwIP_w6300` guest (PIO+DMA QSPI transport, engine PIO-QSI bridge) full DORA: version=0x61, MAC RAW mode, ETH-BEGIN-OK, lease 192.168.4.3, plus HTTP 200 + body hello-openhw through the gateway NAT (M0+ and M33). Cells: `pico-eth-w6300-gateway` and `pico-w6300-gateway` (2/2 PASS, 9.2m on 2026-12-16). |
| Pico-ETH W5500 INTn interrupt (GPIO21) | FULL 2026-12-16 (re-verified) — `Wiznet5500lwIP eth(17, SPI, 21)` on openhw-pico-eth: both `pico-eth-intn-gateway` and `tests/e2e/pico-eth-intn.spec.js` (1/1 PASS, 4.4m on 2026-12-16) pass with `ETH-BEGIN-OK`, `ip=192.168.4.2`, `irq=2`, `IRQ-ARMED-PIN21=1`, `IRQ-ARMED-ANY=1048576`, `INTN-DONE`. |
| Pico 2 W (M33) CYW43 WiFi traffic | FULL 2026-10-20 — openhw-pico-2-w joins the fake AP + gateway DHCP (STATUS=3, IP=192.168.4.2) via unified gateway :5030; the runner boots the RP2350/M33 arch (arch 2) and enables CYW43 + the WS pump. Cell: pico2-w-wifi-gateway. Engine bytes repo-pinned (`src/engines/pico-emu/`) since 2026-10-20 — the old "engine from owner folder (vite alias)" note is stale. |
| Pico 2 W (M33) LAN (2-board TCP) | FULL 2026-10-20 — two openhw-pico-2-w as STAs in one gateway room, static 192.168.4.20/.21, TCP echo both directions observed (SRV-RX:HELLO-LAN, SRV-ECHOED, CLI-RX:ECHO:HELLO-LAN, CLI-LAN-DONE). No clock attr needed — the M33 arch default (150MHz) paces the guest. Cell: pico2-w-lan. |
| Pico 2 W (M33) SoftAP | FULL 2026-10-20 — guest beginAP (APC-IP:192.168.4.1) + STA join on a static address (STS-STATUS=3, STS-IP=192.168.4.20) + TCP echo across the AP<->STA link (APC-CONN:1, STS-ECHOED, APC-RX:AP-ECHO2:HELLO-STA). The guest AP address is engine-fixed at .4.1 (softAPConfig not honored, same as M0+) and the direction is AP-client -> STA-server: the gateway fast-answers ARP for .1 and would steal the AP address from a joining STA (room.go apOwner). Cell: pico2-w-ap2. |
| Pico 2 W (M33) HTTP client | FULL 2026-10-20 — Arduino HTTPClient GET via gateway NAT (10.150.211.85 -> host :8092): HTTP-STATUS=3, HTTP-IP=192.168.4.2, HTTP-CODE:200, HTTP-BODY:hello-openhw. Cell: pico2-w-http-gateway. |
| Pico 2 ETH (M33) W5500 traffic | FULL 2026-10-20 — openhw-pico-2-eth full DORA via unified gateway :5030 (ETH-BEGIN-OK, conn=1, lease 192.168.4.3); MACRAW sock0 on the M33 arch, tickMHz 125 (same engine-side quirk as the M0+ ETH cell). Cell: pico2-eth-gateway. |
| Pico 2 ETH (M33) LAN (2-board W5500 TCP) | FULL 2026-10-20 — two openhw-pico-2-eth in one gateway room, static 192.168.4.20/.21, TCP echo over the W5500 MACRAW path (ETH-BEGIN-OK both, ESRV-IP=192.168.4.20, ECLI-IP=192.168.4.21, ECLI-CONN:1, ESRV-ECHOED, ECLI-RX:ECHO:HELLO-LAN). tickMHz 125 on both boards. Two engine-side facts the cell must respect: the guest waits need delay() (the arduino-pico lwIP pump only runs while the sketch yields — under a busy spin the client emits no frame at all), and both boards keep the engine's default W5500 MAC (4E:55:30:31:02:01, from the engine's fixed Pico board id) — with an explicit per-board eth.begin(mac) the peer's ARP reply is never delivered (the peer never emits it) and connect() times out; engine-side, reported to the owner. Cell: pico2-eth-lan. |
| Pico 2 ETH (M33) HTTP client | FULL 2026-10-20 — Arduino HTTPClient GET via gateway NAT on the W5500 stack: ETH-BEGIN-OK, ETH-IP=192.168.4.4, ETH-GW=192.168.4.1, HTTP-CODE:200, HTTP-BODY:hello-openhw. Cell: pico2-eth-http-gateway. |
| Pico 2 ETH (M33) W6300 traffic | FULL 2026-10-20 — same `ethChip:'w6300'` attr on openhw-pico-2-eth (FQBN wiznet_6300_evb_pico2, RP2350/M33 arch): version=0x61, MAC RAW mode, ETH-BEGIN-OK, lease 192.168.4.4, HTTP 200 + body hello-openhw through the gateway NAT. Cell: pico-eth-w6300-gateway. |
| Pico USB device (CDC) | FULL 2026-10-20 (RP2040 + RP2350: host byte → CDC OUT → guest echo "USBCDC_ECHO:P"; the engine's host-sim enumerates arduino-pico's TinyUSB CDC to `active`; sink `openhw-usb-device` enumState=active rxCount — cells pico-usb). USB-HOST stays ABSENT: every engine USB model is device-only. |
| Pico RTC (rtc.c) | NONE (no cell — the engine models an RTC (`rtc.c`), but the RP2040 has **no RTC silicon** (RP2350 only stamps a timestamp), and no spec drives the engine's RTC, so there is nothing a guest could observe) |
| Pico SD/FATFS (sdcard.c, fatfs.c) | NONE (engine-side, MEASURED at runtime 2026-10-20 and RE-MEASURED 2026-10-22 (identical numbers, repo engine bytes, headless probe `patches/probe-pico-sd-cs.mjs`: `sdcard_load rc=0 bytes=4194304`, `SDPROBE:R0:FF`, `SDPROBE:R8:FF:FF:FF:FF`, `SDPROBE:R41:FF`, `SDPROBE:R58:FF:FF:FF:FF`, GP5 OUT-latch transitions LOW→HIGH→LOW→HIGH→LOW→HIGH, SPI0 CR0=1707 CR1=2 SR=3 CPSR=2 RIS=8, `mirror entries=60`, `CS events (0): (NONE)`) — the ARM path never reports CS assert/deassert to the SPI device — `spi_device_cs()` is called only from the RV32 path — so the SD model's `cs_active` stays 0 and `sdcard_spi_xfer()` returns 0xFF forever; the guest's 60 MOSI bytes DO go out (the engine's own SPI mirror saw them) but 0 CS events, and the raw-SPI bring-up read R0/R7/R1/OCR = 0xFF. Patch `patches/pico-sd-cs-watch.patch` delivered and verified: the same probe answers R0=0x01, R7=0x01 00 00 01 AA, R1=0x00, OCR=0xC0FF8000) |
|  ESP32 WiFi link | FULL 2026-10-15 — Arduino STA join + gateway DHCP (STATUS=3, scan + IP) via unified gateway :5030; the runner passes config.wifi + throttled stats telemetry. Cell: `esp32-wifi-gateway`. Root cause of the RED was a host-side SAB wedge (stats CMD unserviced mid-run), fixed inline in the vendor mirror (see session notes); the engine itself is exonerated. RE-VERIFIED 2026-11-03 (MAC attr 24:6F:28:00:00:31; gateway log shows DISCOVER/OFFER/REQUEST/ACK): the cell now also proves the **scan path** — `SCAN n=1` on a fresh STA, asserted before the join — then `STATUS=3` + `IP=192.168.4.3`. Still open: `scanNetworks()` called AFTER `WiFi.begin()` stalls the guest for minutes and then returns `-2` (3/3 on 2026-11-03), so the cell scans first; see the P6 ask in `vendor/emulator-hook-specs/esp32-emu.md`. |
| ESP32-CAM WiFi link | FULL 2026-10-20 — openhw-esp32-cam STA join + gateway DHCP (STATUS=3, IP=192.168.4.4) on the esp32-cam board preset (4MB flash + 4MB PSRAM, picked from the board type by esp32-runner.ts); engine dials :5030 at boot. Firmware target is the core's generic esp32:esp32:esp32 build (the frontend maps the cam shell to kind 'esp32'; no per-shell FQBN override). Cell: esp32-cam-wifi-gateway.  |
| ESP32-CAM LAN (2-board TCP) | FULL 2026-12-16 — **3/3 green runs** (`6.8m`, `6.4m`, `6.4m`; `CSRV-RX:HELLO-LAN` + `CCLI-LAN-DONE` in every run) in a quiet tree after raising guest `WL_CONNECTED` join timeout to 120s and filtering Vite HMR WebSockets in `tests/e2e/esp32-cam-lan.spec.js`. Two boards in one gateway room, static 192.168.4.20/.21, per-board MAC attr (`24:6F:28:00:00:21/:22`), TCP echo both directions. |
| ESP32 TWAI + `openhw-can-transceiver` | FULL 2026-12-16 — `tests/e2e/esp32-can-transceiver.spec.js` (1/1 PASS, 2.4m, `137` serial lines): `openhw-esp32` (`canPeer: 1`, `driver/twai.h`) wired to `openhw-can-transceiver` (`channel: 'TWAI'`, `variant: 'SN65HVD230'`) receives virtual peer CAN frame (`CAN_START_OK` + `CAN_RX:id=291`). |
| Pico 2 RV32 I2C (`pico2-rv32-i2c`) | NONE 2026-12-16 — `tests/e2e/pico2-rv32-i2c.spec.js` failed (1m4s, `0` serial lines, `verdict.pass=false`); comparison run of `tests/e2e/pico2-rv32-arduino.spec.js` also failed with `0` serial lines (`["serial missing needle: RV32_UART:OK","no serial output captured"]`), confirming an engine-side RV32 regression in the current `pico-emu` build. |
| STM32F4 bxCAN + `openhw-can-transceiver` | FULL 2026-12-16 — `tests/e2e/stm32f4-can-transceiver.spec.js` (1/1 PASS, 1.1m, `26` serial lines: `CAN_READY`, `CAN_INIT_OK`, `CAN_LOOP TX:1 RX:1 ID:123 DLC:8 D0:3020100 D1:7060504`): Discovery F407 (`openhw-stm32f4`) + `openhw-can-transceiver` after fixing `vite.config.js` `stm32f4-emu/wasm` alias + `stm32f4-runner.ts` to load the `.wasm` from the same `f4EngineDir` as `stm32f4-emu/vendor`. |
| ESP32-CAM HTTP client | FULL 2026-10-20 — Arduino HTTPClient GET via gateway NAT (10.150.211.85 -> host :8092): STATUS=3, IP=192.168.4.6, HTTP-CODE:200, HTTP-BODY:hello-openhw (same per-board MAC attr; the scan runs after the proof markers, off the proof path). Cell: esp32-cam-http-gateway. RE-VERIFIED 2026-11-03: STATUS=3, IP=192.168.4.4, HTTP-CODE:200, HTTP-BODY:hello-openhw with the host server on 127.0.0.1:8092 (`SCAN n=-2`, still failing, after the markers). |
| ESP32 multi-board boot | FULL 2026-10-20 — two ESP32 boards in ONE run now boot and run (before this, a 2-board ESP32 run produced NO serial at all). The engine's SAB CMD field holds ONE slot and run() is fire-and-forget, so in multi-board mode the lockstep tick's CMD flood (GPIO-change + 8x LEDC + TWAI/RMT/camera polls — 36.6k CMD exchanges measured in one 90s run) always overwrote the pending RUN and the guest never started. esp32-runner.ts now gates every CMD-posting poll on the core being provably alive and re-posts RUN every 250ms while it is idle (frontend-side fix, no engine change). |
| ESP32 BLE | ABSENT **on this board** (silicon: the classic ESP32 preset has no Bluetooth radio — only the ESP32-C/S/W do; the engine does carry a Bluetooth HCI model for those variants — `native_bt_hci_push_c2h` / `native_bt_hci_h2c_ptr`, `src/engines/esp32-emu/dist/sab/worker-entry.js:7820-7842,8437-8461` — but no cell drives it and the ESP32 board preset cannot use it) |
| ESP32 PCNT | FULL 2026-10-22 — the guest's PCNT unit 0 counts the firmware-driven pulses looped from GPIO12 to GPIO13 (cell `esp32-pcnt`, needle `PCNT_COUNT:` — the counter grows to >= 5). The counter is an ENGINE peripheral (native_pcnt_init/reset in the wasm, the PCNT matrix signals in worker-entry.js), so the host observes the engine's count, not a guest opinion |
| ESP32 SDMMC | NONE (no cell — the engine models SDMMC, but the board's SD path is SPI/SD-SPI (`esp32-sdspi`); nothing drives the SDMMC peripheral) |
| ESP32 ULP | NONE (no cell — the engine has a ULP coprocessor model, no spec drives it) |
| ESP32 FreeRTOS tasks | PARTIAL 2026-10-22 — the cell `esp32-freertos` proves a **second task really runs**: the guest's pinned task increments a counter and the main loop prints it (`RTOS_TASK:` — the count reaches >= 2). The missing observation is named: the only thing the host sees is the GUEST's own counter print — the engine exposes no host-visible task state, so this stays PARTIAL until a task tap exists |
| ESP32 speed (engine pacing) | MEASURED 2026-11-04 — compute-bound guest code runs at **~0.06× wall** natively (~18× slower than a real ESP32): a `volatile` 200k-increment loop reports 32.4M loops per GUEST second (silicon-plausible) but 1.85M per WALL second. Idle waits are fast-forwarded: `delay(2000)` is 330 ms wall at 160 MHz. The pace pill is an EMA of `sim.nanos`: 0.08 on the busy loop vs 2.3 during idle. Gotcha: a plain `total++` loop is folded by the optimizer (46× too fast); the cell uses a volatile counter. **Clock presets SHIPPED 2026-11-04** (160/80/40/20/8; board attr `tickMHz` → init `cpuFrequency`; patched wasm `f860d5a7`): CPU clock = cycles per guest second, APB 80 MHz and RTC 32.768 kHz absolute. Loops/guest-s 32.4M / 16.2M / 8.1M / 4.05M / 1.62M; `delay(2000)` 330 / 382 / 450 / 775 / 1061 ms wall; compute 0.057 / 0.211 / 0.497 / 0.960 / 2.42 guest-s per wall-s. Old blockers were not the model: the backend Intel HEX artifact was never parsed (all-0xFF flash → PC 0x4000fcac, zero serial) and the idle yield used a ~4 ms-clamped `setTimeout` (MessageChannel now). Engine patch uncommitted in the owner repo (baseline `c03f3927`). Cell: `esp32-speed`. |
| ESP32 eFuse | FULL 2026-10-22 — three ENGINE-side facts, delivered to the guest and read back by the host: the 240 MHz default CPU frequency (`ESP_CPU_MHZ:240`), two distinct nonzero words from the engine's RNG (`ESP_RNG:`) and a nonzero eFuse MAC (`ESP_MAC:`) — cell `esp32-sys` |
| ESP32 USB-CDC (usbcdc.rs) | ABSENT at board level (the classic ESP32 has no USB silicon; the model exists in the engine but no board preset exposes it, and no cell can exist on this board) |
| F1 USB-FS extra (usb.rs/otg.rs in engine) | FULL 2026-10-22 — the USB-FS **control plane** is proven on ALL SIX F1 boards (cell `stm32f1-usb`, needle `USB enum done` + the host sink `enumState=enumerated` / `rxCount=89 (the cell asserts rxCount >= 80)`; the guest also prints `USBRST` and `USB_HOST:PASS`). Bus reset + the device/config/lang descriptors + SET_ADDRESS + SET_CONFIGURATION, all host-observed. There is **no CDC/bulk data phase yet**, so the claim is control-plane only — that is why the board table says "no CDC data phase yet" |
| F4 DMA2D | NONE (lane/f4-cov2 2026-10-22 added no DMA2D cell: the engine's F429 DMA2D flag is true — `node_modules/stm32f4-emu/site/stm32f4.js:110` dma2d:true — but the gate is unused, and the new sys-block cell `stm32f4-sysblocks` covers CRC / WWDG / PWR / RCC / DBG only. The gap is the cell, and behind it an engine-side DMA2D model) |
| micro:bit NFC / USB | NFC **NONE** — the engine models NFCT (`nfct_take_tx`/`nfct_complete_rx`/`nfct_field_present`) and the runner pumps it (microbit-runner.ts:609-654), but the cell is **skipped** until the `nfct_nrf.bin` firmware image lands (microbit-nfc.spec.js:12 `test.describe.skip`); USB **ABSENT** (USBD is not pinned on the v2 board) |
| LittleFS/SPIFFS anywhere | NONE (the repo **ships** a littlefs wasm + the FS builders — `src/worker/fs/fs-builders.ts:28,82` — but **no cell** exercises a guest filesystem on any board; the closest proof is the ESP32 flash path (`esp32-nvs`: Preferences put/get + an Arduino EEPROM-on-flash byte roundtrip), which is a raw-flash path, not a POSIX FS) |


## Infra notes (2026-10-10/11)

- F4 pace breakthrough: LOAD-sized chunking (same instructions, more SysTick
  fires per tick) took Disco 45→288 guest-ms/s (6.4x), guardrails green.
  TickMHz divider — see the 2026-10-20 correction below (it is NOT inert;
  the old verdict came from the step-counted pace pill, which is
  divider-independent by construction).
- Engine adoptions: F1 bytes (130 MIPS showcase), F4 bytes (42 MIPS warmed) —
  both export-verified, guardrail-proven. ESP32 bytes refreshed (no speedup).
- ESP32 boot chain fixed (crypto stub, WASM handoff, TWAI wedge, seedMMU
  removal); OLED cell green centrally. TWAI-TX oracle + SD-SPI + sleep are
  engine-side NO-GOs.
- F1 DHT nan regression under active hunt (runner exonerated by A/B, engine
  bytes verified, firmware stable) — bluepill cell marked RED until green.
  RESOLVED 2026-10-20: the RED was the app running the STALE npm engine
  bytes (see below), not the engine; with the pinned owner bytes the cell
  is green 8/8 (BP), 8/8 (MP+CB via maple-cb-2) and 12/12 (gd32 wave2).
  The per-read nan intermittency itself is still there (~1 in 8 reads).
- F1 ENGINE BYTES re-pinned 2026-10-20 (single resolution point):
  the F1 runner resolves `stm32f1-emu` → the npm package, so dev AND the
  built app both ran the OLD npm build (glue 7387b216 / wasm ddfbc2a5 /
  facade 44845aa9 / emulator d2f7fcf3 — 132 wasm exports, pin events as
  triples), while public/vendor carried a THIRD byte set (glue 43c24f16 /
  wasm d1e69c28) that nothing ever loaded. The npm build is an older build
  of the same engine: no `instruction_count_now` / `i2c_clear_rx` /
  `tim_chan_pin` exports and no edge tcount → SoftSerial RX + I2C RTC RED.
  Fix: the owner's matched byte set is committed in src/engines/stm32f1-emu
  (glue 43c24f16 + wasm d1e69c28 + emulator 091a0746 + facade f2cff22c — one
  build, 135 exports) and vite.config.js aliases the npm-shaped specifiers
  onto it, so dev, the built bundle (hashed wasm asset) and the /vendor
  runtime fallback all load the SAME pair. An alias to the owner FOLDER is
  not deployable: the container build (deploy.yml → Dockerfile) checks out
  only this repo + openhw-studio-emulator, so an absolute owner path is a
  hard vite failure, and the owner rebuilds that folder every few minutes,
  so dev could never match a committed deploy snapshot.
- DEPLOY BUILD HAZARD — **RESOLVED 2026-10-20 (lane/engine-bytes)**. The
  hazard was real and it broke the build: `vite.config.js` aliased
  pico-emu + esp32-emu to absolute owner-folder paths, and the owner's
  `esp32 emu/dist/` was deleted mid-session, so `npm run build` failed with
  `[vite:worker-import-meta-url] Could not load …/esp32 emu/dist/sab/
  worker-proxy.js … ENOENT`. In CI/Docker the same aliases point at folders
  that do not exist at all → hard build failure, and the built Pico wasm
  asset carried an absolute owner path.
  Fix (the F1 pattern, applied to every engine): the bytes are now committed
  in this repo and the aliases point at them, so dev, `npm run build` and
  the runtime `/vendor/board-engines/…` fallback all read the SAME files:
  - `src/engines/pico-emu/` — glue `picoemu.wasm.js` (md5 6db7199b) + wasm
    `picoemu.wasm.wasm` (md5 c52436a0), a MATCHED pair, byte-equal to the
    owner's `rp2350/Pico-emu/web` build of 2026-11-28 (RV32 SIO GPIO map fix).
  - `src/engines/esp32-emu/dist/sab/` — `worker-proxy.js` (md5 3c5c1866) +
    `worker-entry.js` (md5 4afe24dd), byte-equal to the runtime-fallback
    mirror, i.e. the OpenHW-patched bytes (node:crypto MD5 stub, inline
    `CMD_GET_WIFI_STATS` + `CMD_GET_TWAI_TX` service while RUN=1).
  The owner folder stays reachable for engine development with
  `OPENHW_ENGINE_FROM=owner npm run dev` (never in CI). Proven after the
  change: `npm run build` green with no owner path in `dist/`, pico-usb
  (M0+ + M33) green, esp32-wifi-gateway green. Provenance + refresh recipe
  in `src/engines/*/README.md` (same shape as stm32f1-emu).
  The npm endgame stays a one-file flip: when the engines are published,
  the alias entries in `vite.config.js` are removed and the bare specifiers
  in the runners resolve to the packages.


- Pace pill now reports step-counted virtual time (was wall clock — always
  ~100%). Expect single digits on F4 at 1x; that is the truth.
- PROOF STANDARD (new): every board proves guest-time advance — pace specs
  assert monotonic millis + divider markers vs wall elapsed, alongside the
  serial needle. Speed is a main test now, not an observation.
- F4 tickMHz divider: the 2026-10-10 "PROVEN INERT" verdict was WRONG and
  is retracted 2026-10-20. It was taken from the step-counted pace pill
  (virt-ms/s), which is divider-independent BY CONSTRUCTION and therefore
  could not observe the effect. Measured A/B on the deployed engine bytes
  (wasm md5 9455e31c, glue md5 19a9630), same sketch (Disco + MAX7219),
  same box, back to back, guest-ms per WALL second:
    tickMHz:24 (div=7) -> 1267   |   default (div=1) -> 158      (8.0x)
  and in an earlier session with a lighter sketch: 469 vs 106 (4.4x) —
  the ratio moves with the host load, because a 7x-faster SysTick also
  means 7x more ISR entries and on a busy host the ISR storm eats part
  of the gain. So the divider really does speed the GUEST clock up
  ~4-8x (the guest SysTick LOAD is rewritten 168000 -> 24000). The e2e
  cell `stm32f4-clock` proves the divider is ARMED (the F4CLK:div=7 write
  receipt) and that the guest clock advances in exact delay(2000) quanta
  (measured: 50 of 50 sample pairs exactly +2000 guest-ms); it
  deliberately makes NO acceleration claim (one run cannot measure a
  ratio) and it asserts the guest advance in guest-time quanta, not in
  wall-dependent milliseconds — the old "max(millis) >= 8000" floor turned
  the cell into a host-speed test (on a slow host the guest clock only
  reached ~2300 guest-ms in 120 s and the cell failed although the clock
  was fine: it had advanced by exactly one delay quantum). F4 preset is
  attr-only (no menu); F1/Pico/ESP32 dividers share the design and are
  UNVERIFIED for effect — no acceleration claims until pace tables prove
  them (Pico set_clock and ESP32 nanos-scaler are engine-honored by code
  reading, still unproven live).
- ENGINE-BYTE INTEGRITY CHECK (new, 2026-10-20) — `npm run check:engine-bytes`
  re-measures the **Engine byte status** table above, READ ONLY, on demand:
  it hashes the repo-pinned bytes and the owner folder's bytes and prints
  `engine | pinned file (md5) | owner folder file (md5 | MISSING) | verdict`.
  Verdicts: SAME / DIFFERENT (the owner rebuilt — information) /
  MISMATCHED PAIR (a glue+wasm pair moved inconsistently — the dangerous
  one: it is what a bad hand-copy produces) / NOT BUILT (the owner folder
  has no build output) / MISSING + MIRROR DRIFT (the **repo** side is broken
  → non-zero exit) / OWNER ABSENT (no owner folder — normal on CI) /
  N/A (no owner: the pure-JS `avr8js` package, the repo-only Pico fork).
  It exits non-zero **only** when the repo side is broken, because the
  owner folders are moving targets and a DIFFERENT owner folder is
  information, not a failure. The tool is also a unit test
  (`tests/unit/worker/engine-bytes.test.mjs`): the repo side is intact, the
  CI degradation path exits 0, and the run is provably READ ONLY (the
  watched trees are byte-identical afterwards). The refresh protocol —
  refresh only from a **stable** owner build, always take glue + wasm +
  facade from **one** build, run the check before *and* after, re-run that
  engine's cells afterwards — is in `docs/engine-bytes.md` and next to the
  bytes in `src/engines/<engine>/README.md` (and
  `public/vendor/board-engines/<engine>/README.md`).
- GATEWAY DNS (2026-10-20) — the unified gateway advertises its own
  resolver (192.168.4.1) in the DHCP lease: `openhw-unified-gateway`
  **main** @ `3f8814b` "DHCP: advertise the gateway resolver (192.168.4.1)
  as the lease DNS server" (`dhcp.go` — 192.168.4.1 first, 8.8.8.8 kept as
  the secondary fallback). `git branch --contains 3f8814b` → `main`; the
  running binary carries the change (its DHCP log line is
  `Offering %s (dns %v)`). A guest therefore gets a working resolver
  **straight from the lease** — no `WiFi.setDNS()` needed — which is what
  the `pico-wifi-dns` lease case now asserts unconditionally (the old
  `test.skip(!process.env.DHCP_DNS, …)` opt-in is gone).

## Deliberately out of scope (engine-limited)

- **USB-HOST everywhere** — every engine's USB model is **device-only**:
  the micro:bit glue exposes no USB host peripheral, the Pico engine's USB
  model enumerates a device (CDC) and never enumerates a host, and the F1
  `usb.rs` model is a device stack. Declined, not deferred: no engine can
  express "the guest enumerates a peripheral".
- **DSI, SWD/JTAG/DFU/OTA** — no engine models a debug/boot **host**: the
  **Debug** column of the system table is FULL for STM32F4 (2026-10-22 — the
  guest-visible DBGMCU / ITM / DWT taps are proven by cell `stm32f4-sysblocks`)
  and PARTIAL for STM32F1 (the guest reads the per-chip DBGMCU IDCODE — cell
  `stm32f1-dbg` — but the host-side SWD surface is never called). No family
  has a SWD/DFU/OTA HOST, so an external flash programmer stays out of scope.
- **Native CAN-FD on F1/F4/ESP32** — classic-only silicon (bxCAN has no FD
  controller); the FD proof is the AVR's **external** MCP2518FD bridge
  (avr-mcp2518fd → `CANFD_LOOPBACK_OK`), which is why the AVR row says
  ABSENT for CAN-2.0 but FULL for CAN-FD.

## Next to prove (NONE cells worth a cell)

**Owner tags** (who has to act, so the queue is actionable):
`[frontend]` = a runner/harness/cell change we own ·
`[engine owner]` = a patch for the engine's own repo (deliver as a patch,
never an in-place edit in the read-only engine folders) ·
`[user decision]` = a product/scope call only the user can make.

Ordered by leverage — the top of the list is where the next hour should go.

1. **ESP32-CAM 2-board LAN** — the cell exists and passes 2 of 3 runs
   (FLAKY, **not** green). Two failure signatures: (a) the client stops
   after `CCLI-BEGUN` (the SAB proxy busy-spins per CMD while the engine
   only services a fixed allow-list inline during RUN=1, so a CMD the
   runner polls wedges the board worker); (b) the server never joins
   (`CSRV-STATUS=3` missing). Two fronts: (a) `[frontend]` stop calling
   CMDs the engine cannot service mid-run; (b) `[engine owner]` widen the
   inline allow-list (the `CMD_GET_WIFI_STATS` inline service is already
   in the committed bytes). Tooling: `tests/e2e/esp32-cam-lan-diag.spec.js`,
   `patches/esp32-cov-diag-probe.patch`. **Acceptance: 3 of 3 green runs.**
   `[frontend] + [engine owner]`
2. **Pico SD (the CS watch)** — the ARM path never reports CS to the SPI
   device, so the SD model stays inactive and every answer is 0xFF
   (measured at runtime: 60 MOSI bytes, 0 CS events). The patch
   `patches/pico-sd-cs-watch.patch` is delivered and verified in a patched
   build; it needs the owner to land it and rebuild glue+wasm as ONE pair.
   `[engine owner]`
3. **Pico RV32 GPIO-out + the RV32 SPI CS** — the SIO map patch is
   delivered and verified (`patches/pico-rp2350-sio-gpio-map.patch`) but
   not landed, and the RV32 SPI path additionally needs a CS watch
   (`spi_device_cs()` is called only from the ETH paths). Until both land,
   the RV32 row's GPIO / PWM / SPI columns stay NONE. `[engine owner]`
4. **Pico 1-Wire / DHT / IR** — the IN-latch inject is reachable from the
   frontend again, but the engine still exposes no one-wire/PIO observe
   tap, so the 1-Wire, IR and DHT columns on the ARM rows cannot be
   closed. `[engine owner]`
5. **AVR SoftSerial RX + USART RX (all four boards)** — the runner HAS a
   software-serial RX decoder but it samples the **TX** pin
   (`observeSoftSerialTx` → `state.lastLevel`, avr-runner.ts:907-911)
   while the RX line (`setSoftSerialRxLevel`, avr-runner.ts:863) is only
   driven HIGH once at init (avr-runner.ts:608); no AVR cell injects a
   byte into the USART RX either. Every AVR SoftSerial/UART RX cell stays
   PARTIAL until the decoder samples the RX pin. `[frontend]` (the
   sampling source) or `[engine owner]`
6. **F4 CRC on the F429** — the new sys-block cell runs CRC on 4 of the 5
   dice (F407 / F401 / F411 / F407VE); the F429 has `crc:true` in the
   engine CHIPS table but is not in the cell's CRC_TYPES list. One line to
   close. `[frontend]`
7. **F4 1-Wire / DHT22** — engine-side: `SysTick->VAL` is modelled as a
   latch toggle, not a down-counter, so the STM32duino `micros()` is
   1 ms-quantised and the 26 µs/70 µs slots are undecodable. Patch and
   write-up delivered (`patches/f4-systick-val-downcounter.patch`,
   `patches/README-f4-systick-val.md`); the cell stays RED until the
   owner rebuilds the wasm and the glue together. `[engine owner]`
8. **micro:bit I2S / NFC / NVS / TEMP** — four cells exist but are
   **skipped** (microbit-i2s.spec.js:10, microbit-nfc.spec.js:12,
   microbit-nvs.spec.js:8, microbit-temp.spec.js:14). Each needs a fixed
   `.bin` image (I2S, NFC) or a runner patch + image (NVS, TEMP) that
   nobody has produced yet. `[user decision]` (produce the images) +
   `[frontend]` (the runner patches).
9. **micro:bit BLE** — CLOSED 2026-11-30. Cells: `microbit-ble`
   (in-process virtual air), `microbit-ble-bumble` (real Bumble air GATT +
   stack-derived SMP keys), `microbit-ble-phy` / `microbit-ble-multipath`
   (two-ray RSSI host/guest agreement), `microbit-ble-multidev` (two boards),
   **`microbit-ble-three`** (THREE board workers, each with its own engine
   and WebSocket on ONE owner Bumble air bridge, three simultaneous GAP/GATT
   flows, three `connection open` lines). Raw SMP PDUs are NOT guest-visible
   through the PINNED S132 SVC face by source (`sd_ble.rs` SVC table + Nordic
   `ble_gap.h`/`ble_ranges.h`; unimplemented SVCs return
   `BLE_ERROR_NOT_SUPPORTED`), so the owner adds an **additive** ABI outside
   that range: guest SVC 0xC0..0xC3 + three `ble_owner_smp_*` host exports.
   **`microbit-smp-both`** proves both sides derive the LTK: Bumble runs a
   real SMP pairing (debug scalar) and publishes its stack LTK + the actual
   0x0C/0x04 air PDUs; the guest takes those PDUs, derives DHKey + LTK via
   SVC 0xC2/C3, and posts its own DHKey-Check PDU via 0xC1 — host truth
   asserts guest LTK hex == Bumble LTK byte-for-byte. MicroPython BLE remains
   BLOCKED: v2.1.2 source has no BLE module; v2.0.0-beta.5 boots but raises
   ImportError on `bluetooth`; CircuitPython 8.2/9.2/10.3.2/11.0.0-beta.0
   ship `_bleio` but never hand off from bootloader to REPL in this engine.
   Exact URLs/vectors in `microbit-mp-ble.spec.js` + hook spec.
   `[source proof + frontend + owner ABI]`
10. **Retro 8086 PIC / 8237 DMA** — the engine exposes `dma_status`
    (multi_cpu_emu.js:119) but no cell drives a transfer; the 8259 PIC's
    other IRQ lines are unproven too (the four timer-IRQ cells only cover
    IRQ0 / IM1 / VIA / Timer0). `[frontend]` for the cell, `[engine owner]`
    if the 8237 needs a new export.
11. **Retro bit-bang peripherals** — the 8086/8088/8085/8051/6502/Z80 rows
    are all NONE in the bit-bang column: the engine exposes
    `i2c_read`/`i2c_write` (:238/:247) and `spi_read`/`spi_write`
    (:704/:712) but no spec drives a bit-banged I2C/SPI/PWM/SD transaction
    on any of them. `[frontend]` (the cell) — the engine side looks present.
12. **Retro UART RX on the other ISAs** — the 8251 echo is proven on the
    8086 (`retro-rx-echo`) and the 8088 (`retro-8088-gpio`); the 8085 /
    8051 / 6502 / Z80 UART is TX-only (console). `[frontend]`
13. **AVR IR 38 kHz carrier** — all four boards decode a raw mark/space
    envelope looped back D3→D2 (1 ms bit). The carrier cannot survive
    emulation timing at a 26 µs half-period (avr-softproto.spec.js:9-12),
    so the IRremote path needs an engine-side carrier model.
    `[engine owner]`
14. **ESP32 DevKit SD-SPI + sleep** — engine-side NO-GOs: the card's
    answers do not reach the guest and the sleep path is not reachable.
    `[engine owner]`
15. **F4 SAI full-duplex** — the SAI column stays "data path only" until
    the model gains clocking. `[engine owner]`
16. **ATtiny85 native USI / ADC / INT0** — the ATtiny85 row is an
    honest-substitution row: the backend has no attiny toolchain, so every
    tiny firmware is Uno-compiled and runs the Uno-class models over the
    real P-net. Proving native silicon needs a tiny toolchain **and** the
    USI/ADC models wired. `[user decision]` (toolchain) + `[engine owner]`
    (USI wiring).
17. **Pico RV32 core** — the RV32 row runs a REAL arduino-pico RISC-V
    sketch (cell pico2-rv32-arduino → `RV32_UART:OK`), but the engine's
    rv32 core has **no GPIO model** (so its whole GPIO / bit-bang / ADC
    column is ABSENT) and no MicroPython path. A toolchain is a
    `[user decision]`; a GPIO model is an `[engine owner]` ask.
18. **ESP32 FreeRTOS host-side observation** — the cell proves a second
    task runs (the guest's `RTOS_TASK:` counter advances), but the only
    observation is the GUEST's own print; a host-visible task tap would be
    needed to make that column FULL. `[engine owner]` (or `[frontend]` if
    the runner can read a task state out of the engine).

**Closed since the previous sweep** (kept here so the queue is not
re-litigated): the Pico IN-latch inject (the frontend blocker is gone —
GPIO-in and EXTI are green on BOTH boards), the F1 USB-DEV control plane
(6/6 green, cell `stm32f1-usb`), the Mega / Nano / MapleMini sweeps
(`avr-mega-periph`, `avr-nano-periph`, `stm32f1-maple-cb` / `-2` are
green) and the F4 system blocks (CRC / RNG / CRYP / WWDG / PWR / Clocks /
Debug — cell `stm32f4-sysblocks`).

Engine-side asks that are NOT frontend work (deliver as patches, never
in-place edits in the read-only engine repos): F4 `SysTick->VAL`
down-counter (`patches/README-f4-systick-val.md`), pico IN-latch + SD CS +
the RV32 SIO map + the M33 SHA-256 CSR map + the M33 WDT ROM patch +
softAPConfig + the `live=0` DHCP stall, esp32 `scanNetworks()` hang +
`wifi-fix@a0684ef` merge, F4 `fault_pc` export. MicroPython on F4 needs an
upstream image + a runner REPL inject path (no frontend shortcut).

## STM32F4 engine benchmark (2026-11-27, owner build adopted)

Cell `tests/e2e/stm32f4-bench.spec.js` measures a FIXED instruction budget
(80M fused stack-counter inner iterations, `for (volatile int i = 0; i <
4000; i++)`) by timing the guest's GO→DONE serial gap, so boot/compile
overhead cannot contaminate the ratio. Two runs per arm, same box, matched
glue+wasm pairs (the older npm arm used npm's own wasm, not the new one):

| arm | wall for 80M inner iterations | throughput |
|---|---|---|
| npm `stm32f4-emu@1.6.x` pair | 22.0 s / 15.6 s | 3.64M / 5.14M inner iters/s |
| owner build, `tb` on (shipped) | 9.6 s / 10.6 s | 8.37M / 7.55M inner iters/s |
| owner build, `tb=off` | 9.5 s / 11.6 s | 8.46M / 6.92M inner iters/s |

=> **~1.6–1.9x faster** on this in-app sketch (host load moves the arms;
two runs each, not a lab benchmark). Most of the win is the Rust core's
fused delay loop in the new wasm; `tb` itself is within noise here, but is
kept on because the owner's own web app enables it by default and their
`eth_http` workload measures ~320–340 page MIPS with it. A fixed 30 s wall
window with an Arduino-style volatile loop showed only ~1.25x — that sketch
compiles to a different loop shape and is NOT the fused path.

### Runner pacing follow-up (2026-11-28)

The ~6x gap to the owner's 290-340 page MIPS was **the app's pacing budget,
not runner waste**. Temporary worker instrumentation over a 9.4 s run showed
566.9M guest instructions executed in 7.58 s inside `stepBudget` = **74.8
MIPS, exactly the runner's old 75K instr/ms setting**, with 476 ticks ~20 ms
apart (16 ms engine + 4 ms timer), 80% of wall in the engine and zero
governor skips. The owner's headline is an unpaced direct `execute` batch.

`stm32f4-runner.ts` now uses `budgetForDelta = 200K instr/ms` and
`maxBudgetPerTick = 4M`, so a 168 MHz guest (1 guest-ms = 168K instructions)
can approach 1x real time; the wall governor still caps sustained guest time
at `speed x wall`. Same fixed-budget benchmark: **8.0M -> 9.6-9.9M inner
iters/s (~1.2x)**. Beyond real time (`speed=2`) measured 9.1-9.8M iters/s —
no gain, i.e. engine-bound, so the change is deliberately capped at 1x.
Timing cells after the budget change: `stm32f4-clock` 1 passed,
`stm32f4-spi` 1 passed, `stm32f4-pace` 1 passed, `stm32f4-periph-x` 16 passed.

Regression cells after the swap (owner engine, `tb` on, gateway :5030 up):
`stm32f4-clock` 1 passed, `stm32f4-gpio-rtc` 10 passed, `stm32f4-adc` 1
passed, `stm32f4-spi` 1 passed, `stm32f4-pace` 1 passed, `stm32f4-eth-gateway`
1 passed (DHCP ack + DORA). `stm32f4-1wire` remains 5 failed — the documented
pre-existing NO-GO (`SysTick->VAL` latch, patch delivered, not applied).

## ESP32-S3 / C3 / C6 chip boards on esp32sim (2026-11-29)

Three new Boards-palette shells (`openhw-esp32s3` "ESP32-S3 (esp32sim)",
`openhw-esp32c3` "ESP32-C3 (esp32sim)", `openhw-esp32c6` "ESP32-C6 (esp32sim)")
resolve to `runners/esp32sc-runner.ts` / engine `esp32sim` (same runner as the
classic A/B board, which is unchanged). `execute.ts` matches the chip tokens
before the generic esp32-emu branch; board type (or a `chip` attr) selects the
boot arg, mask ROM, flash/PSRAM and clock. The frontend compiles each chip's
own merged Arduino `.bin` (`esp32:esp32:esp32{s3,c3,c6}` FQBN) and the pinned
rebuilt bridge WASM (sha256 `c4a02c870…`) is byte-identical in all three repo
mirrors.

| Chip | Board arg | Mask ROM (sha256 prefix) | Clock | Flash / PSRAM | Guest GPIO map used by the host-truth cell |
|---|---|---|---|---|---|
| S3 | `none` (bare module) | `c0ce0f33` | 240 MHz | 4 MB / 2 MB | LED 5, button 4, I2C SDA 6 / SCL 7, SPI SCLK 12 / MISO 13 / MOSI 14 / CS 15, LEDC 16, ADC1 2 |
| C3 | `esp32c3` | `19ac22e0` | 160 MHz | 4 MB / 0 | same pin numbers; SPI 12–15 are bridge-mapped in the C3 chip model (see `sperte/esp32sim/docs/esp32c3.md`) |
| C6 | `esp32c6` | `788e1d38` | 160 MHz | 4 MB / 0 | same pin numbers; C6 pin map also exposes GPIO 22/23 (`docs/esp32c6.md`, Xiao/Waveshare boards) |

**Provenance of the guest:** the host-truth circuit runs the same operations as
`sperte/esp32sim/wasm/openhw-{s3,c3,c6}-components-evidence.json` (GPIO LED,
button input, I2C SSD1306, SPI MAX7219, LEDC PWM, ADC1 potentiometer); the
frontend runner now also feeds the LEDC snapshot into host actuator models.

**Exact e2e output** (`tests/e2e/esp32sim-chips.spec.js`, serial workers, final
cells after the framed-ABI swap: **all non-skipped cells green** (S3 full suite 7 passed / 3 skipped; C3/C6 UART cell re-run green after the serial-input path was switched to `OpenHWE2E.serialInput`). Later full-suite reruns were intermittently disrupted by Vite full reloads from other agents' concurrent source edits (e.g. `useSchematicExport.js`), so those navigation failures are not attributed to this engine work):

- Catalog: `{"catalog":[true,true,true],"families":[esp32s3/esp32c3/esp32c6 → esp32sim + runners/esp32sc-runner.ts],"classic":esp32sc → esp32sim,"old":esp32 → esp32-emu}`.
- Boot (each): pinned WASM SHA-256 asserted in-page; `boot rc=0 chip=[{"name":"host-bridge","chip":"esp32s3"}]` (also `esp32c3`, `esp32c6`); compile probe `fqbn=esp32:esp32:esp32s3|c3|c6`, `artifacts=["bin","elf"]`.
- Matrix (identical on all three): `ADC=2048`; LED `status=dim`, `current=8.18 mA`; PWM LED `status=dim`, `glow=true`; SSD1306 `vramFillPercentage=0.5`, `displayOn=On`; MAX7219 `matrix=[126,48,0,0,0,0,0,0]`, `shutdown=false`; potentiometer `resistanceRatio=0.5`, `signalVoltage=1.65`.
- Button (each): scripted press/release observed by the guest as `BTN=1`, `BTN=0`, `BTN=1` with host `totalPresses=1`.
- Skipped (3): WiFi/BLE host cells — no frontend host cell exists; the clone's `openhw-{s3,c3,c6}-{wifi,ble}-evidence.json` is engine evidence only, not claimed as frontend proof.

**Classic esp32sc regression after the swap:** `esp32sc-vs-esp32.spec.js` A/B
numbers: `openhw-esp32sc` needle 3554 ms wall, guest/wall 0.999; `openhw-esp32`
needle 3822 ms, guest/wall 2.798; the LED and PWM-buzzer host cells passed.
The gateway adapter was observed with `up:true` and frames `out:1, in:1`, but
the full `esp32sc-gateway.spec.js` cell could not finish: concurrent agents'
`npm run build` and Vite full reloads destroyed the evaluate context three
times (also reproducible on an isolated snapshot server). This is reported as
a blocker, not claimed green.

**Honest gaps:** no one-wire/RMT (DS18B20/DHT22/NeoPixel), camera or
MicroPython bridge on this runner; WiFi/BLE stay `test.skip`. The unrelated
`[Validation] Engine failed: showAutofix is not defined` console line comes
from `useValidationCore.js` (another lane) and the run continues.


### Transaction framing + protocol matrix expansion (2026-11-29, same branch `md`)

**What replaced the heuristic.** `esp32sc-runner.ts` used to reconstruct
Adafruit_SSD1306 Wire transactions from a flat byte capture: a table of SSD1306
command argument counts plus a "is this 0x40 a data burst?" look-ahead decided
where to inject synthetic START/STOP. That guess could never decode a generic
display library. The runner now calls the new additive ABI exports:

| Export | Record (little-endian, whole records only) |
|---|---|
| `esp32sim_bridge_i2c_txn_take(e, ptr, cap) → bytes` | `u8 bus, u8 addr, u8 flags (bit0 read, bit1 nack, bit2 truncated), u8 reserved, u16 len, u16 seq, u8[len] data, u8 stop` (1 = real controller STOP, 0 = repeated start). `data` is what the guest wrote or what it actually received, address byte excluded. |
| `esp32sim_bridge_spi_txn_take(e, host, ptr, cap) → bytes` | same layout; `bus` = host 2/3, `addr` = requested MISO length, `data` = MOSI bytes of one controller USR transfer. |
| `esp32sim_bridge_i2s_take(e, port, ptr, cap) → i16 samples` | cumulative captured TX PCM (S3 GDMA only), fed into `onI2SFrame` pairs. |

The I2C records are written by `HostI2cDevice::{start,write,read,stop}` in
`wasm/src/host_bridge.rs`, which the I2C controller calls at its real
RSTART/WRITE/READ/STOP command boundaries (`esp-periph/src/i2c.rs`, `fn step`).
SPI records are written at each `BoardModel::spi_tx/spi_transfer` callback —
one record per USR transfer. All 15 original exports and `esp32sim_new` are
unchanged; the rebuilt module has 107 function exports / 17 `esp32sim_bridge_*`
plus `esp32sim_new_bridge`.

**Generic library proof (direct ABI, no frontend):** `node
sperte/esp32sim/wasm/openhw-probe/i2c-txn-framing-proof.mjs all` →
`wasm/openhw-i2c-txn-framing-evidence.json`, `allGreen: true` on classic,
S3, C3 and C6. The generic `components_probe.ino` firmware performs one Wire
transaction to 0x3C with `[0x00, 0xa0..0xaf]` (recorded as **one** write record
with `stop=1`, no heuristics), a pointer write `0x10` at 0x42 followed by a
read record `deadbeef` with `read=1`, and eight one-byte SPI transfers
(`9a bc de f0 01 02 03 04`, each with its own STOP record; classic uses host 3,
the RISC chips host 2). Every record is closed and the streams drain to zero.

**Frontend host-truth cells** (`tests/e2e/esp32sim-chips.spec.js`, S3/C3/C6,
serial workers):

- SPI displays: MAX7219 `lastFrame=[12,1,10,8,11,7,1,126,2,48]`,
  `matrix=[126,48,0,0,0,0,0,0]`, `shutdown=false`; 74HC595 `shiftReg=165`,
  `storageReg=165`, `outputs=165` from guest `SPI.transfer(0xA5)`.
- PWM actuator: LEDC duty 128 @ 1 kHz → buzzer custom `status=Buzzing`,
  `frequency=1000 Hz` (runner now publishes `pulseUs`/`periodUs` into
  `PWMProtocol`'s 4-sample window).
- UART bidirectional: host `OpenHWE2E.serialInput('Z','board1')` → guest
  prints `UART_RDY`, `RX=Z`, `UART_DONE`; injection path is the UI serial API
  into the runner's UART0 RXD, TX leg is the observed serial output.
- ADC/GPIO: potentiometer `ADC=2048`, `resistanceRatio=0.5`; pushbutton
  `BTN=1 → BTN=0 → BTN=1`, `totalPresses=1`.
- I2C OLED: classic `esp32sc-oled.spec.js` fill `3.4 %`, 78 lit VRAM bytes,
  `displayOn=On`, `i2cRxBytes=1080` with the heuristic removed.

**`test.skip` cells with exact ABI reasons:** I2S/MAX98357 (`SocBus::audio()`
is populated only by S3 GDMA; `esp32c3/src/soc.rs:268` and
`esp32c6/src/soc.rs:245` return empty PCM; `i2s_take` is a snapshot, not a
per-port framed TX event), 1-Wire/DHT22 (no RMT/one-wire capture hook:
`BridgeBoard::rmt_frame` forwards without recording), WiFi/BLE (no frontend
radio host cell). These are not weakened cells — they assert nothing.

### 2026-11-30 follow-up: forwarded HCI, I2S, one-wire, MicroPython BLE

**Engine bytes:** rebuilt `esp32sim-bridge.wasm` md5
`d8563cce74b261861b0fbd9e32bae514` (sha256
`c4ea33cd0c890b80ee60f662efceb4a2ed973221cc684af2d984dade3fdc4499`,
4,945,773 bytes) adds one **additive** export,
`esp32sim_bridge_gpio_schedule(e, ptr, cap)`; 10-byte records
`u64le cycle, u8 pin, u8 level` feed the CLI's script timeline, so a host can
place DHT reply edges at exact guest cycles. Three mirrors + `dist/` are
byte-identical and `npm run check:engine-bytes` is OK. `npm run build` green.

**I2S:** `tests/e2e/esp32sc-i2s.spec.js` unskips an S3 cell: guest needles
`NEW:1 INIT:1 EN:1 I2S_FRAMES_SENT` plus host MAX98357 `totalFrameCount > 0`
from `i2s_take`. The direct-ABI receipt
`wasm/openhw-s3-i2s-take-evidence.json` records 132 captured frames; the
captured PCM values are zero in this build, so the cell claims frame capture,
not audio fidelity. C3/C6 stay skipped with the exact empty-`audio()` reason.

**1-Wire:** `wasm/openhw-{s3,c3,c6}-onewire-schedule-evidence.json` prove the
new schedule ABI and the existing GPIO-edge capture: guest start edge captured
and host levels `0,1,0` observed on all three chips. Full DHT22 library decode
at stock 26/70 us slots remains a **precise blocker**: the guest's GPIO
polling loop costs more than a pulse width in this engine (measured 50/94 us
for 26/70 us slots, later bits lost); `onewire-dht22-proof.mjs` retains the
negative result and width trace. No component-truth DHT cell is claimed.

**BLE:** MicroPython v1.29 `bluetooth` is now proven on S3 and C6 as well as
C3 (scan/advertise with host truth, plus real Bumble GATT read
`48656c6c6f20576f726c642073617973204e65696c` / write `4f4857` / read-back
`4f4857`); receipts `wasm/openhw-mpy-{s3,c3,c6}-{scan,advertise,advertise-hci}-evidence.json`.
The frontend worker now has `ble-forward` / `ble-hci-rx` / `ble-hci-relay` ops
and an H4 fan-out; `tests/e2e/esp32sc-ble-hci.spec.js` drives the WebUI relay
against a real Bumble central on S3/C3/C6 with curated flash images whose
hashes are in `public/firmware/esp32sc-hci-ble-NOTICE.txt`. Final result: **3/3 green in one serial run** with the matching full
`esp32sc-c6-hci-ble-app.elf` on C6 (the tiny C6 symbol ELF crashed the guest
after the first H4 exchange, so the spec uses the full ELF there).
Each run shows guest `01030c00` → Bumble `040e0401030c00`, Bumble
`advertisement`/`connected`/SC pairing, and GATT read
`48656c6c6f20576f726c642073617973204e65696c` / write `4f4857` / read-back
`4f4857` / `gatt-complete`.

### Guest-created GATT DB, visible BLE host cell, mixed-arch WiFi (2026-11-30)

Closes the three remaining Pico gaps without changing engine wasm bytes
(`c0acfbb`/`a3863ab8` preserved; no `src/cyw43.c` edit, so the pinned
pico-emu glue `6db7199b` + wasm `c52436a0` are untouched and
`npm run check:engine-bytes` stays green).

| Gap | Cell | Host truth |
|---|---|---|
| Guest (not runner) creates the GATT table | `pico-ble-gatt-guestcreated.spec.js` | New owner firmware `test-firmware/ble_gatt_guest{,_pico2}.uf2` (generator `gen_ble_gatt_guest.py`, derived from `gen_ble_arm.py`) emits **vendor HCI 0xFCD2** on the CYW43 H2B ring after HCI RESET: handle `0x0015`, UUID `0x2A58`, props `0x0A`, value `4755455354444221` ("GUESTDB!"). Runner supplies **no `gattDb`** attr. Guest prints `ARM BLE GATTDB-OK` → `ADV-OK`; real Bumble central `CENTRAL_READ1:4755455354444221`, `CENTRAL_WRITE:42554d424c452121`, `CENTRAL_READ2:42554d424c452121`, `CENTRAL_DONE`. **2/2 green** on Pico W + Pico 2 W. |
| BLE only in gateway frames → visible frontend host | `pico-ble-host.spec.js` + board UI `data-testid="pico-ble-status"` on `openhw-pico-w` / `openhw-pico-2-w` | The board component now renders an on-canvas BLE badge with data attributes; the cell asserts the badge is visible and drives a real Bumble central against the same guest-created characteristic (host truth `CENTRAL_READ1/WRITE/READ2/DONE` exact). Guest `ARM BLE GATTDB-OK`/`ADV-OK` in the verdict. **2/2 green** (one cell per W board). |
| Concurrent Pico W + Pico 2 W stations in one room | `pico-wifi-mixed-room.spec.js` | Distinct CYW43 MACs `DE:AD:BE:EF:00:20` (M0+ server) / `DE:AD:BE:EF:00:21` (M33 client); `SRV-STATUS=3`, `CLI-STATUS=3`, **independent IPs `SRV-IP=192.168.4.20` / `CLI-IP=192.168.4.21`**; cross-traffic `SRV-RX:HELLO-MIXED`, `SRV-ECHOED`, `CLI-RX:ECHO:HELLO-MIXED`, `CLI-MIXED-DONE`. **1/1 green**. No transport fix needed. |

- Owner native `ctest`: **511/511** (new `test_gatt_guest_hci_register` feeds the
  exact guest FCD2 command through `bt_gatt_test_hci_cmd`, checks CC status 0,
  then performs ATT read/write/read-back across the LE-Connect DB reset).
- Firmware bytes: `web/ble_gatt_guest.uf2` md5 `190757ee79b6be01d4b1e43d9758a8a3`,
  `web/ble_gatt_guest_pico2.uf2` md5 `c48639e9b15287317e0dc9b888cdbbcb`;
  byte-identical copies in frontend `public/firmware/`.
- Commits: owner `9e2a1ac`; frontend `0a77a28f`, `0ba44a3b`, `86d534ad`,
  `50ae2617`, `dd7f4e10`, `d1b87cec`, `1baf4880`, `74d210b6`; emulator
  `212ec57`. No push.
- Honest limit unchanged: a full Arduino **BTstack `BLE.begin()`** still stalls
  with Bumble/RootCanal (trace `…0x2018×4, 0x200B`); the guest-created table
  is emitted by a bare-metal guest over the same ABI, not introspected from a
  BTstack/MicroPython guest's RAM. The visible badge's data attributes do not
  live-sync during a headless run (UI state channel), so its values are logged
  rather than asserted; the host truth comes from the external central.

## Pi runner performance profile (2026-12-01, uncommitted, pi-runner lane)

Measured with a CDP-instrumented Playwright harness (`.tmp-vitest/perf/pi-prof.mjs`,
not committed): Chromium headless against the live dev server, 12 s steady-state
window (30 s for unkernel), 2 runs per slot before and after, plus a third
confirming run for rp4a/pi5. "Needle" = wall ms from run start to the guest's
own serial needle; "guest/wall" = the UI's measured EMA from the runner's guest
clock; "main task" = CDP `Performance.TaskDuration` delta on the page target;
"worker busy" = CPU-profile samples minus `(idle)` samples in the simulation
worker target. Runs share one machine with other lanes' e2e work, so wall-time
variance is real; the deterministic improvements (shim fetch span, worker
busy CPU) are far larger than the noise.

| slot / engine | needle before → after (ms) | guest/wall before → after | worker busy before → after (ms) | main task before → after (ms) | Pyodide shim span before → after (ms) |
|---|---|---|---|---|---|
| pi3 / pyodide | 11482, 12542 → 9998, 9616 (avg 12012 → 9807) | 2.78, 2.42 → 2.31, 2.47 | 3859, 5550 → 3541, 3606 (avg 4705 → 3574, −24%) | 13.98, 17.66 → 14.89, 14.66 | 422 → 86, 100 |
| rp4a / pyodide | 7749, 7910 → 15181, 10724, 7373 (noisy; third run 7373 < both before) | 2.65, 1.95 → 2.49, 3.11 | 3898, 4582 → 3175, 3412 (avg 4240 → 3294, −22%) | 14.68, 15.48 → 11.95, 14.33 | 316 → 89, 76, 255 |
| pi5 / pyodide | 6829, 13207 → 11810, 14502, 6294 (noisy; third run 6294 < both before) | 2.56, 2.51 → 2.75, 2.24 | 3636, 6511 → 3266, 3471 (avg 5074 → 3369, −34%) | 13.17, 19.42 → 13.15, 15.52 | 431 → 89, 85, 79 |
| rp4b / sbc-emu | 4500, 7179 → 4247, 6058 | 1.08, 1.02 → 1.84, 1.03 | 2780, 3074 → 2446, 2624 (avg 2927 → 2535, −13%) | 14.99, 15.16 → 14.49, 13.66 | n/a |
| rp4a / unkernel | 7501, 7223 → 5720, 6600 | 0 (engine has no guest instruction clock; stage/log telemetry only) | 5859, 5307 → 4644, 4708 (avg 5583 → 4676, −16%) | 24.42, 23.19 → 22.79, 23.08 | n/a |

Main-thread long tasks (per 24 s window) stayed high and are **not** attributed
to these runners: e.g. pi3 60/63 tasks totalling 6.7/9.3 s before vs 77/67
totalling 7.9/6.7 s after; unkernel 120/102 → 133/128 with ~10.9 s total both
sides. CDP main-thread sampling attributes the hot frames to
`html2canvas.js:5591 copyCSSStyles` (up to 805 samples), `chunk-FD5SMSK5.js:7649
diffProperties` / `:3366 validateProperty$1` / `:3460 warnUnknownProperties`,
and Monaco `editor.api-…:43 measureReferenceDomElement`; all UI-owned, left
untouched. The separate `autowiring.worker.ts` burns ~2.1–2.6 s CPU in every
Pi window (also outside this lane).

### Optimizations applied (runner files only)

- `src/worker/runners/rpi-pyodide-runner.ts`: the 72 immutable shims are now
  fetched in bounded parallel batches of 12 with a module-level text cache
  (one await per batch instead of 72 serial awaits, and zero re-fetches on a
  second boot in the same worker); `numpy` is loaded only when the guest script
  mentions `numpy`/`picamera2` (otherwise a multi-MB wheel was unpacked at
  boot); `pumpAdc` publishes a new state object only when the board facts or
  channel values actually change, instead of allocating and marking
  `stateChanged` on every 8 ms tick (the guest ADC wiring still updates on
  every raw change). Script resolution moved ahead of `ensurePyodide()` so the
  lazy-numpy predicate sees the real sketch.
- `src/worker/runners/sbcemu-runner.ts`: wasm, snapshot and the 32 MiB SD card
  are fetched in parallel and memoized at module scope; the synchronous XHR
  inside `sbc_disk_read` (a multi-hundred-ms worker stall on first guest disk
  access) is gone; wired inputs, sensors and analogue channels cache the last
  value pushed into the guest, so unchanged values no longer cross the wasm
  boundary every 12 ms tick. Guest semantics are unchanged: every value change
  is still pushed.
- `src/worker/runners/unkernel-runner.ts`: the pinned data template is cached
  across boots, console encoder/decoder are reused, and held-line telemetry is
  re-asserted at most every 80 ms (guest line writes still publish
  synchronously through the wasm import). LED telemetry cells remain green.

No guest semantics, no test assertion, and no engine byte mirror was changed
(`npm run check:engine-bytes` is untouched; no wasm/vendor file was edited).
`npm run build` stayed green; `public/version.json` build noise was reverted.

### Regression evidence

- `tests/e2e/pi-performance.spec.js` (new, this lane): **5/5 passed** — real
  guest needle + wired host LED truth on pi3/rp4a/pi5 pyodide, rp4b sbc-emu,
  rp4a unkernel; also asserts shim count/span and nonzero guest/wall EMA.
- `pi-console.spec.js`: **9/9 passed**.
- `pi-all-boards-matrix.spec.js`: **4/4 passed**.
- `board-speed-panel.spec.js`: **4 passed, 1 skipped** (the skip is the
  pre-declared unkernel engine gap). First attempt failed only because another
  lane edited UI sources mid-run and Vite navigated the page; a rerun with no
  concurrent edit passed.
- `pi-full-matrix.spec.js` (different lane's spec): the three Pyodide cells
  failed with `serial missing needle: PIF_READY / no serial output captured`.
  They fail identically with all three runner files restored to HEAD (verified
  by a A/B run, logs in `.tmp-vitest/perf/e2e-pi-full-matrix-py-baseline.log`),
  so this is a harness/spec issue, not a runner regression. Its 4 non-Pyodide
  cells (unkernel ×3, rp4b ×1) passed with the optimized runners.
