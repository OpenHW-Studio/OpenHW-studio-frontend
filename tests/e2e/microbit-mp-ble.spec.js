import { test } from '@playwright/test';

// BLOCKED — no micro:bit v2 MicroPython image reachable here exposes a
// working `bluetooth` (or CircuitPython `_bleio`) module. Evidence gathered
// 2026-11-29/30 from source + five fetched firmware candidates. This cell
// stays SKIPPED rather than faked; the supported BLE proofs are the owner
// fixed-firmware cells (incl. the additive raw-SMP ABI cell).
//
// 0. v2.1.x source (tag v2.1.2, commit 0697c6d, GitHub API recursive tree,
//    https://api.github.com/repos/microbit-foundation/micropython-microbit-v2/git/trees/0697c6d5b035e9369d3f2142b1d7a4cbe2301b11?recursive=1):
//    98 files, ZERO BLE-named sources (no modbluetooth.c / _bleio / ble_*).
//    Community fork `jareds/microbit-micropython-bluetooth` (master, 97
//    files) is a V1 codal port with no v2 Bluetooth module or prebuilt hex.
//
// Evidence from 2026-11-29 (retained below):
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
// 3. CircuitPython 8.2.0 / 9.2.0 / 10.3.2 / 11.0.0-beta.0 micro:bit v2
//    `.combined.hex` (URL pattern
//    https://downloads.circuitpython.org/bin/microbit_v2/en_US/adafruit-circuitpython-microbit_v2-en_US-<version>.combined.hex).
//    All ship `_bleio` (10.3.2 at image offset 344756, 11.0.0-beta.0 at
//    350459) and list Bluetooth/BTLE, but with this byte-matched engine
//    neither vector table reaches a REPL: bootloader table 0x1000 (SP
//    0x200013C8 / PC 0x25F40) faults or is silent; application table 0x27000
//    (9.2.0 SP 0x20020000 / PC 0x28D10) prints only `Serial console setup`
//    then stalls across 80M instructions (zero faults). The bootloader
//    never hands off to CircuitPython, so no `_bleio` import is reachable.
//
// The supported BLE proofs are the fixed-owner-firmware cells
// `microbit-ble.spec.js`, `microbit-ble-bumble.spec.js` (real Bumble air),
// `microbit-ble-multidev.spec.js` / `microbit-ble-three.spec.js` (two and
// three boards on one bridge), and `microbit-smp-both.spec.js` (additive
// owner raw-SMP ABI: both sides derive the LTK). Kept skipped rather than
// faked; unskip only with a real BLE-capable image.
test.describe.skip('micro:bit v2 MicroPython BLE (blocked: no working bluetooth module)', () => {
  test('import bluetooth and advertise', async () => {
    // No reachable image provides `bluetooth`/`_bleio`; intentionally empty.
  });
});
