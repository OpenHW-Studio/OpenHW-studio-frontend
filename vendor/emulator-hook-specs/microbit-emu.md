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
* **Two-device network (2026-11-29): `tests/e2e/microbit-ble-multidev.spec.js`.**
  Two `openhw-microbit-v2` boards (mb1, mb2) each run the fixed
  `ble_bumble_face.bin` in its own board worker, each with its own engine
  instance and its own WebSocket to the SAME owner bridge process. The cell
  asserts two `B:ALL-OK` guest serial markers, `overAir:true` plus a live
  conn handle and GATT read 87 / write [90] host truth on BOTH boards, and
  exactly two `connection open` lines in the bridge log. This is the connected
  virtual network: two simultaneous GAP/GATT links on one owner air bridge.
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
  Request/Response/Confirm/Random/DHKey Check (`bumble/smp.py`). The guest
  cannot itself run Confirm/Random/DHKey Check — this is now **CLOSED BY
  SOURCE, not an emulation shortcut**:

  - Exact pinned surface: owner `nrf52833-periph-wasm/src/sd_ble.rs:203-272`
    lists all 67 S132 SVC numbers the guest can invoke. Its security calls
    are `0x7E AUTHENTICATE`, `0x7F SEC_PARAMS_REPLY`, `0x80 AUTH_KEY_REPLY`,
    `0x81 LESC_DHKEY_REPLY`, `0x82 KEYPRESS_NOTIFY`,
    `0x83/0x84 LESC_OOB_DATA_GET/SET`, `0x85 ENCRYPT`,
    `0x86 SEC_INFO_REPLY`, `0x87 CONN_SEC_GET`; its security events are
    `0x13 SEC_PARAMS_REQUEST`, `0x14 SEC_INFO_REQUEST`,
    `0x15 PASSKEY_DISPLAY`, `0x16 KEY_PRESSED`,
    `0x17 AUTH_KEY_REQUEST`, `0x18 LESC_DHKEY_REQUEST`,
    `0x19 AUTH_STATUS`. Every one carries
    semantic values (sec params, auth key, P-256 key/DHKey, keyset) —
    none takes or returns an SMP PDU byte array.
  - Nordic source of that surface: S132 API `ble_gap.h`, `enum BLE_GAP_SVCS`
    (pinned header mirrors:
    `https://raw.githubusercontent.com/NordicSemiconductor/nRF5-SDK-for-Mesh/master/external/softdevice/s132_5.0.0/s132_nrf52_5.0.0_API/include/ble_gap.h`
    and `https://raw.githubusercontent.com/virtualabs/nrf5-sdk-gablys/master/components/softdevice/s132/headers/ble_gap.h`)
    enumerates exactly those calls and `enum BLE_GAP_EVTS` exactly those
    events. There is no `sd_ble_gap_smp_*` / PDU take-post function in any
    `ble_*.h`: the SoftDevice's Security Manager owns the SMP state machine.
  - `ble_ranges.h` (same directories) states that any SVC number inside a
    module's allocated range that is not one of the enumerated calls returns
    `BLE_ERROR_NOT_SUPPORTED` — an unimplemented number cannot be reused as
    a raw-SMP escape hatch. The owner model matches this exactly:
    `sd_ble.rs:1416` `handle_svc()` answers `NRF_ERROR_NOT_SUPPORTED` (6)
    for every unallocated number in `0x60..=0xBF` while the stack is up,
    so a guest cannot smuggle SMP PDUs through an undefined SVC.
  - The wasm glue also exports `ble_smp_f4/f5/f6/g2` and
    `ble_lesc_dhkey/public_key` from `smp_crypto.rs`, but those are HOST-side
    calls (ordinary exports), not SVC numbers — guest firmware cannot reach
    them via `svc`. They are crypto primitives, not SMP PDU transport.
  - The real SMP wire exchange is on the air side: owner bridge
    `tools/ble_air_bridge.py:987-999` runs `Connection.pair()` and captures
    `EVENT_PAIRING`/`PairingKeys` (LTK/IRK/CSRK), delivered to the guest as
    `bond_keys`. This is the only faithful guest-visible result of SMP.

  Adding a non-S132 "SMP PDU take/post" SVC would break the pinned SoftDevice
  ABI, so it is deliberately NOT added; the exact source is above.
* **MicroPython BLE alternatives — searched + tried 2026-11-29.** Three
  candidate images were fetched and boot-attempted against the byte-matched
  owner engine (headless probe using the exact MBR→app pump from owner
  `demo/parts/ble_lang/run_mpy_repl.mjs`, 20K-instruction slices):
  1. Official MicroPython v2.0.0-beta.5 hex
     (`https://github.com/microbit-foundation/micropython-microbit-v2/releases/download/v2.0.0-beta.5/micropython-microbit-v2.0.0-beta.5.hex`,
     md5 `3b2e26ff3b18b6a87218195b390a6b80`). Earlier note claimed no REPL;
     corrected: with the app vector at `0x1C000` (SP `0x20020000`,
     PC `0x2de91`) it **does** boot to `MicroPython v1.13 ... >>>` with zero
     faults. Typing `import bluetooth` into that live REPL returns
     `ImportError: no module named 'bluetooth'`; the image has no
     `bluetooth`/`_bleio` string. So it boots but has no BLE Python API.
  2. CircuitPython 10.3.2 micro:bit v2 `.combined.hex`
     (`https://downloads.circuitpython.org/bin/microbit_v2/en_US/adafruit-circuitpython-microbit_v2-en_US-10.3.2.combined.hex`).
     This MicroPython fork DOES ship `_bleio` (string at image offset
     344756) and is listed with feature Bluetooth/BTLE, but its two vector
     tables (`0x1000` SP `0x200013C8` PC `0x25F41`, `0x27000` SP
     `0x20020000` PC `0x28D01`) never reach a banner: with the driver's
     watchdog hand-off it only repeats `Serial console setup` from the
     bootloader, and with no watchdog reset it emits nothing at all across
     240M instructions (zero faults). No `_bleio` import is reachable.
  3. CircuitPython 11.0.0-beta.0 (same URL pattern, version 11.0.0-beta.0):
     `_bleio` present (offset 350459); same boot stall, same result.
  Source survey: microbit-foundation issue #51 ("Full Bluetooth 5.1 stack
  for V2?") is open; `ble_ranges`/fork trees of micropython-microbit-v2
  (`zzeekk`, `Marylo29`, `MinoruInachi`, GitHub API recursive trees) contain
  no `modbluetooth.c`/`_bleio`; micropython issue #7543 ("wanted: bluetooth
  S113/S140") is closed; official BLE docs say V2 implements BLE flashing
  only. No published image gives us a working `bluetooth`/`_bleio` REPL, so
  `microbit-mp-ble` stays skipped rather than faked.

## Raw-SMP ABI — both sides derive the pairing key (2026-11-30)

The S132 source survey above is still the reason a guest cannot run SMP
through the PINNED SoftDevice face (67 SVCs + ble_ranges.h NOT_SUPPORTED).
It is now COMPLEMENTED by an **additive owner ABI outside that range**:

* Guest SVCs **0xC0..0xC3** (`sd_ble.rs` `owner_dispatch`, routed by
  `thumb.rs` before the S132 range): `SMP_PDU_TAKE` (host raw PDU -> guest
  RAM), `SMP_PDU_POST` (guest raw PDU -> host), `SMP_DERIVE` (mode 1
  public-key, 2 ECDH DHKey, 3 f5 MacKey+LTK through `smp_crypto.rs`), and
  `SMP_STORE_LTK`. Zero pinned SVC numbers changed; S132 behavior is bit
  identical.
* Host exports `ble_owner_smp_pdu_inject` / `ble_owner_smp_take_post` /
  `ble_owner_smp_guest_ltk`; engine pair refreshed byte-for-byte
  (glue md5 `5ba8007f`, wasm `ec355ec4`, owner commit `6c1eba2`).
* Bridge `smp_pair` runs a real Bumble LE Secure Connections pairing with
  `debug_mode=True` (fixed Core Spec debug scalar), hooks
  `smp_manager.send_command/on_smp_pdu`, and captures the actual 0x0C
  PublicKey + two 0x04 Random PDUs (65/17/17 B) plus the session addresses;
  `smp_keys` publishes Bumble's stack-derived LTK.
* Guest firmware `blinky/ble_fw/ble_smp_guest.c/.bin` (1104 B, md5
  `4c06bc07`) takes those four PDUs, derives DHKey + LTK via SVC 0xC2,
  stores the LTK via 0xC3, posts a 0x0D DHKey-Check PDU via 0xC1.
* `tests/e2e/microbit-smp-both.spec.js` asserts guest UART LTK hex ==
  host `bleOwnerGuestLtk` == Bumble `bleOwnerBumbleLtk` (16 B), PDUs in
  both directions, and the bridge's `real SMP pairing completed` log.
  Headless proof (`.probe-tmp/probe-smp-bumble.mjs`): Bumble LTK
  `2C25B510EF6E22115CD66722B7AC0280` == guest LTK on a fresh pairing.
  This is a REAL two-sided derivation, not a stub: Bumble ran Confirm /
  Random / DHKey-Check over LocalLink; the guest ran the same SVC-exposed
  crypto on the captured wire values.

## Three-participant air network (2026-11-30)

`tests/e2e/microbit-ble-three.spec.js` extends the two-board cell to
**three** board workers (mb1/mb2/mb3), each with its own engine instance
and WebSocket to the same owner bridge. It asserts three `B:ALL-OK`
markers, three `overAir:true` GATT read 87 / write [90] truth sets, and
exactly three bridge `connection open` lines — three simultaneous GATT
flows on one Bumble LocalLink.

## MicroPython/CircuitPython BLE image — expanded search (2026-11-30)

Added to the candidate list above (all still blocked):

* Official **v2.1.2** source (tag commit `0697c6d`, 98 files, GitHub API
  recursive tree): no BLE-named source at all. Community fork
  `jareds/microbit-micropython-bluetooth` (97 files) is a V1 codal port
  with no V2 module or prebuilt HEX.
* CircuitPython **8.2.0** and **9.2.0** `.combined.hex` (same download URL
  pattern): `_bleio` present; boot probe against the byte-matched engine
  (`.probe-tmp/probe-cp-boot.mjs` / `probe-cp-app.mjs`) shows the
  bootloader table 0x1000 (SP `0x200013C8`, PC `0x25F40`) faults/stalls
  and the application table 0x27000 (9.2.0 SP `0x20020000`, PC `0x28D10`)
  prints only `Serial console setup` then never reaches a banner or REPL
  (80M instructions, zero faults). The bootloader hand-off into
  CircuitPython is the blocker, so `_bleio` cannot be imported. No custom
  MicroPython `modbluetooth` build is feasible: upstream
  `extmod/modbluetooth.c` requires an HCI BLE host stack
  (NimBLE/Zephyr/BlueDroid), which has no transport in this S132-SVC-only
  engine; no published v2 image bridges it. `microbit-mp-ble` therefore
  stays skipped with this evidence.
