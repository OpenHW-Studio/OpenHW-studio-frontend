import { test } from '@playwright/test';

// BLOCKED — MicroPython v1.18/v2.1.2 `bluetooth` module does not exist.
// Evidence (checked 2026-11-29):
//   * GitHub API tree of microbit-foundation/micropython-microbit-v2@master
//     has no `modbluetooth.c` (nor any bluetooth module source); the port
//     exposes microbit/pin/audio/log/radio/... only.
//   * Official docs https://microbit-micropython.readthedocs.io/en/v2-docs/ble.html
//     say V2's only implemented BLE feature is BLE flashing (partial
//     flashing was added in v2.0.0-beta.5), not a GATT/bluetooth API.
//   * GitHub releases API for that repository lists exactly one asset per
//     release: `micropython-microbit-v2.X.Y.Z.hex`. No BLE-enabled image
//     is published; the pinned image has MICROBIT_BLE_ENABLED: 0.
//   * The owner repo has no MicroPython source checkout to rebuild from
//     (owner `mc/` is a MakeCode project, not MicroPython); building would
//     require fetching the MicroPython + CODAL submodules and writing a
//     missing `bluetooth` module — a new feature, not a config flip.
// Kept skipped (rather than faked). The supported BLE proof is the fixed
// owner firmware cell `microbit-ble.spec.js` (c_ble_face.bin), with the
// opt-in real Bumble path in `microbit-ble-bumble.spec.js`.
test.describe.skip('micro:bit v2 MicroPython BLE (blocked: no bluetooth module)', () => {
  test('import bluetooth and advertise', async () => {
    // No image provides `bluetooth`; this test intentionally has no body.
  });
});
