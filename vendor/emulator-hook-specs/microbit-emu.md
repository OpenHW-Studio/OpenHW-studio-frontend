# microbit-emu (nRF52833) hook spec — OpenHW runner contract

Engine: owner first-party folder `/home/danish1075/Documents/microbit-v2`
(`nrf52833-periph-wasm`, frozen v1 JS API per `demo/API.md`). Consumed
from exact paths (AGENTS.md engine-sourcing rule): the runner imports
`src/worker/engines/microbit/nrf52833_periph_wasm.js` (vendored copy of
`demo/pkg/`) + `public/wasm/nrf52833_periph_wasm_bg.wasm`; fixed
firmwares in `public/firmware/microbit/`. Flipping to npm is a root swap
in those two places.

## Lifecycle (runner-owned, `microbit-runner.ts`)

`reset_state()` → `i2c_register_slave("TWIM0", addr)` per discovered
slave (BEFORE init) → `init()` → `WasmCpu(sp, pc, 512K, 128K)` with
SP/PC from the image vectors → `load_firmware(bytes, 0x0)` →
`cpu.step(N)` + `tick_peripherals()` + EASYDMA pump every frame.

## Runner-owned pumps (no engine changes)

- UARTE TX: `uarte_take_txdma` → `mem_read` → `complete_txdma`.
- TWIM0 OLED: `twim_take_txdma` → bytes feed the shared I2C bridge
  (init stream lands in the SSD1306 model); `twim_take_rxdma` →
  model bytes → `mem_write` → `complete_rxdma` (DMA path never
  touches the `i2c_push_rx` polling queue — frozen-v1 contract).
- SPIM2 TX / SPIM3 RX: demo-parity loopback (mem_read/0xFF-fill).
- SAADC: 0x80 mid-scale fill (no ADC cell yet).
- GPIO: edge P0..P20 publish; `gpio_set_input` injects; matrix
  rows/cols feed board telemetry (`matrixLit`).

## Firmware kinds

Fixed `.bin` only (no backend core): board `firmware` attr URL +
`FIXEDBIN:` sentinel (compile bypass in `boardLoopPrologue.js`;
`programmableBoards` gates in `runPreflight.js`, `SimulatorPage.jsx`,
`hardwareUtils.js`, `protocol-routing.js` all include microbit|nrf52).
Images: hello (UARTE0), blinky (P0.21 matrix row + serial),
oled (TWIM0 SSD1306 init + status read), spim23 (SPIM2 TX + SPIM3 RX).

## PROVEN since the first version of this spec (2026-10-20)

Three gaps listed below are now **closed** (cells green):

* **UART RX** — `tests/e2e/microbit-uart-rx.spec.js`. The root cause was
  **our wiring**, not the engine: `ArmEngineHooks.injectUartByte` was never
  implemented by the micro:bit engine, so every byte the host handed us
  (serial console / inter-board UART) was dropped. The runner now queues RX
  bytes (bounded at 256) and drips **one byte per frame**, paced on
  `EVENTS_RXDRDY` (`0x40002108`) — the engine's RXD holds a single byte, so
  a second arrival before the firmware reads RXD latches a real OVERRUN and
  the byte is lost. The byte is also mirrored into the RXD EasyDMA ring
  (`RXD.PTR` + `RXD.AMOUNT`) so DMA-mode firmware receives it too. We never
  early-complete a staged RX DMA transfer (that fires ENDRX with no re-arm
  and the input stalls).
* **SAADC (AIN0)** — `tests/e2e/microbit-saadc.spec.js`. The dead ADC path was
  also **our wiring** in three parts: the runner never populated
  `compAttrById` (so every board-attr path was dead code), the runner had no
  rail power (a component wired to 3V3/GND saw 0 V), and the SAADC pump
  wrote a constant `0x8080` fill. It now converts the sampled pin voltage
  into SAADC counts and writes the sample into RESULT RAM before completing
  the transfer (scale: internal 0.6 V reference, gain 1/6 → 3.6 V full
  scale, 12-bit → 0..4095).
* **PWM0** — `tests/e2e/microbit-pwm.spec.js`, using the owner's P164
  readback gear (`pwm_get_duty` / `pwm_get_freq_hz` /
  `pwm_observe_seq_word`): the runner reads `SEQ[0].PTR` / `SEQ[0].CNT`,
  pulls the compare word from guest RAM, feeds it to `pwm_observe_seq_word`,
  reads the duty/frequency back and pushes the duty to the LED model **on
  that net only** (`PSEL.OUT` → pin), publishing `pwmDutyBp` / `pwmFreqHz`
  on the board telemetry.

## BLE (added 2026-11-28)

The owner firmware-visible BLE face is fully modelled (67 S132 SVCs, GAP/GATT,
per-link security, owner `tools/ble_air_bridge.py` virtual air peer — 42/42
live E2E in the owner harness). Our frontend previously claimed no BLE cell
because the pinned MicroPython image has `MICROBIT_BLE_ENABLED: 0`.

* Supported path: **owner built-in virtual air peer**. The runner drains
  `ble_take_job()` and answers GAP CONNECT with `ble_complete_gap_connect_ret`
  and GATTC READ with `ble_complete_gap_connect_ret`/`ble_complete_gattc_read`
  from `ble_batt_level()`. `tests/e2e/microbit-ble.spec.js` runs the smallest
  owner BLE image (`blinky/ble_fw/c_ble_face.bin`, 750 B, md5
  `5470ba655f04ae01d65ecdd2bb98af92`) via the board `firmware` attr and
  asserts `C:ALL-OK` plus host state `bleEnabled:true`, `bleConnHandles:[1]`,
  `bleJobs:2`, `bleBatt:87`.
* OPT-IN real Bumble path (2026-11-29): board attr `bleBridge`
  (`ws://127.0.0.1:<port>`) makes the runner speak the owner bridge's JSON
  to `tools/ble_air_bridge.py` (Bumble 0.0.231 LocalLink). `microbit-ble-bumble`
  proves CONNECT + GATT READ (87) + GATT WRITE ([90]) + pairing/RSSI with
  `overAir:true`, real air RSSI (−50 dBm) and 58 bond-key bytes.
  `microbit-ble-phy` proves deterministic host path loss (57 dB -> −57) and
  JustWorks pairing/bond keys on the virtual air path; `microbit-nvs` is
  unskipped with owner-built `nvs_nrf.bin` (flash word 0xCAFEBABE).
* A Linux `hciN`/BlueZ path in the browser is **not** supported: Bumble runs in the
  owner's Python bridge process, not in the browser. The wasm exports are
  synchronous take/complete calls with no HCI transport, so there is no
  evidence for Linux/BlueZ/Bumble parity from the frontend. No claim made.
* Limits retained: virtual air (no RF spectrum/multipath), MicroPython BLE
  disabled, pairing/crypto math is driver-side (owner docs §8).

## Gaps (engine-side, still open)

- **TWIM1 internal sensors** — LSM303 + KL27 (UIPM/USB-FLASH) are now
  modelled host-side (`src/engines/microbit/{lsm303,kl27}.ts`) and are what
  lets the MP image reach its REPL; die temperature is the separate TEMP
  model (`temp_set_celsius`).
- **Capacitive touch** — not modelled.
- **SPI displays** — not modelled as engine parts; a host MAX7219 is driven
  by GPIO edges from MP (`microbit-mp-spi.spec.js`).
- **NVMC NVS** — FIXED 2026-11-28: flash programs are AND-only through
  `mem.rs` with NVMC.CONFIG WEN/EEN gate, staged page erases are applied
  lazily, and the SD flash SVCs (0x28/0x29 plus the image's 0x12 write)
  are modelled. `microbit-mp-fs` proves `os.listdir()` and `import mylib`. MP `open('mylib.py','w')` reports 7 bytes then `os.listdir()`
  is empty and `import mylib` raises ImportError. No owner `nvs_nrf.bin`
  exists; `microbit-nvs.spec.js` keeps its skip with this evidence.
- **PPI / GPIOTE** — not modelled.
- **RNG** — engine tap exists, no cell; **TEMP is GREEN** in MP
  (`microbit-mp-temp.spec.js`, `temperature()` tracks board `tempC` 0/40).
- **MicroPython for micro:bit** — CLOSED 2026-11-28 (`microbit-micropython`,
  `microbit-mp-i2c`, `microbit-mp-spi`, `microbit-mp-temp`). `main.py`
  (PYSCRIPT sentinel) boots the owner MicroPython v1.18 HEX image via the
  MBR→app reset recipe with QSPI flash + TWIM1 parts, then types chunked
  `exec()` lines into the live REPL over paced UARTE0 RX. Proven: host LED,
  5×5 matrix union, host SSD1306 vram fill, host MAX7219 digit registers,
  die temperature. All three former gaps are CLOSED 2026-11-28 on the
  byte-matched rebuilt engine: `microbit-mp-adc` (host counts 1877/683 →
  guest 117/42), `microbit-mp-fs` (`os.listdir()` + imported module prints
  42), and `microbit-mp-spi-hl` (high-level `spi.write()` → host MAX7219
  registers/matrix).
- **I2S / NFC fixed-bin cells** — CLOSED 2026-11-28 with owner
  `blinky/i2s_nrf.bin` + `blinky/nfct_nrf.bin` (byte-copied); runner
  `pumpSysExtras` now performs the owner driver handshakes (patterned RX +
  mailbox, NFCT `RESP` peer frame) and both specs are unskipped/green.
- **EASYDMA / memcpy cell** — the DMA path is exercised (UART RX mirror,
  PWM SEQ readback), but there is no dedicated EASYDMA/memcpy proof cell
  yet.
- **OVERRUN pacing** — the runner's one-byte-per-frame drip works around
  the single-byte RXD; a bulk-inject API would remove the workaround.

## Remaining-limit closure (2026-11-29)

* **RF/multipath** — `sd_ble::air_path_loss_computed_db()` now combines
  free-space loss, a specular two-ray ground reflection (Γ=-1, antenna
  heights 1.0/1.5 m) and a bounded channel term; `ble_set_air_distance_m`,
  `ble_set_air_channel`, `ble_air_model` expose it. Measured cells:
  1 m/ch0 (2402 MHz) → loss 53 dB, guest RSSI −53; 40 m/ch39 (2480 MHz)
  → loss 76 dB, guest RSSI −76, with host/guest agreement. Still not
  physical RF: no random fading, no spectrum analyser, no silicon timing.
* **SMP crypto** — owner `tools/ble_air_bridge.py` now performs real
  Bumble `Connection.pair()` (JustWorks SC) over LocalLink and captures
  `EVENT_PAIRING` `PairingKeys`; the runner installs those stack-derived
  bytes (e.g. LTK `51 75 5f 6a 8e 0f 1e 92 ...`) instead of the old
  deterministic 16..31 pattern. Bumble implements Pairing
  Request/Response/Confirm/Random/DHKey Check (`bumble/smp.py`). Honest
  limit: the guest SoftDevice face exposes high-level pairing events and
  reply SVCs plus `smp_crypto.rs` primitives, but **no raw SMP PDU take /
  post API**, so the guest cannot itself run Confirm/Random/DHKey Check;
  keys are derived by the Bumble stack and delivered to the guest.
* **MicroPython BLE alternatives** — fetched the official v2.0.0-beta.5
  hex (md5 `3b2e26ff3b18b6a87218195b390a6b80`) from the GitHub release;
  its UICR app base is `0x77000` and direct-vector boot reaches PC
  `0x77333` but emits no REPL in our harness, and the hex has no
  `bluetooth` string. microbit-foundation issue #51 ("Full Bluetooth 5.1
  stack for V2?") is open; micropython issue #7543 ("wanted: bluetooth
  S113/S140") is closed; official BLE docs say V2 implements BLE
  flashing only. No published image exposes `bluetooth`, so
  `microbit-mp-ble` stays skipped.
