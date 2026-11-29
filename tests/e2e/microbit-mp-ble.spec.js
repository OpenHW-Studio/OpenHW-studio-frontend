import { test } from '@playwright/test';

// BLOCKED — no micro:bit v2 MicroPython image reachable here exposes a
// working `bluetooth` (or CircuitPython `_bleio`) module. Evidence gathered
// 2026-11-29 from source + three fetched firmware candidates:
//
// 1. microbit-foundation/micropython-microbit-v2 master + community forks
//    (GitHub API recursive trees for zzeekk / Marylo29 / MinoruInachi):
//    no modbluetooth.c, no _bleio, no BLE source. Issue #51 ("Full
//    Bluetooth 5.1 stack for V2?") is OPEN; maintainer says V2 only
//    supports BLE flashing. https://github.com/microbit-foundation/micropython-microbit-v2/issues/51
// 2. Official v2.0.0-beta.5 hex (md5 3b2e26ff3b18b6a87218195b390a6b80,
//    https://github.com/microbit-foundation/micropython-microbit-v2/releases/download/v2.0.0-beta.5/micropython-microbit-v2.0.0-beta.5.hex)
//    DOES boot to a live REPL in our engine (app vector 0x1C000, SP
//    0x20020000, PC 0x2de91), but typing `import bluetooth` returns
//    `ImportError: no module named 'bluetooth'`; the image has no
//    `bluetooth` string at all.
// 3. CircuitPython 10.3.2 / 11.0.0-beta.0 micro:bit v2 combined.hex
//    (https://downloads.circuitpython.org/bin/microbit_v2/en_US/adafruit-circuitpython-microbit_v2-en_US-<version>.combined.hex)
//    DO ship `_bleio` (offsets 344756 / 350459) and list Bluetooth/BTLE,
//    but with this byte-matched engine neither vector table (0x1000 or
//    0x27000) reaches a REPL: only the bootloader's `Serial console setup`
//    on watchdog hand-off; no banner and no import in 240M instructions.
//
// The supported BLE proofs are the fixed-owner-firmware cells
// `microbit-ble.spec.js`, `microbit-ble-bumble.spec.js` (real Bumble air)
// and `microbit-ble-multidev.spec.js` (two boards, one air bridge). Kept
// skipped rather than faked; unskip only with a real BLE-capable image.
test.describe.skip('micro:bit v2 MicroPython BLE (blocked: no working bluetooth module)', () => {
  test('import bluetooth and advertise', async () => {
    // No reachable image provides `bluetooth`/`_bleio`; intentionally empty.
  });
});
