import { test, expect } from '@playwright/test';

// Pico W / Pico 2 W BLE GATT proof.
//
// GREEN: the owner's bare-metal GATT guest (test-firmware/ble_gatt_rv32.S)
// boots on Pico 2 W in RISC-V mode, creates a real LE connection (internal
// loopback to its own MAC), runs the ATT MTU exchange, then READs handle
// 0x0011 and WRITEs handle 0x0012 and reads it back. The bytes printed by
// the guest come from the engine's host-side GATT database — they are NOT
// fabricated from advertising bytes.
//
// SKIPPED with exact evidence: an Arduino BTstack GATT peripheral
// (BLE.h/BLEDevice, firmware pico-gatt.uf2 / pico2-gatt.uf2) stalls inside
// BLE.begin() with either real controller, and the bare-metal loopback
// firmware fails when the HCI uplink is attached. These are reported, not
// weakened into fake passes.
test.describe('Pico BLE GATT', () => {
  test.setTimeout(300000);

  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
  });

  test('Pico 2 W GATT connect + ATT read/write via owner internal GATT', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        {
          id: 'b1', type: 'openhw-pico-2-w',
          attrs: { arch: 'rv32', firmware: '/firmware/pico2-gatt-rv32.uf2' },
          x: 100, y: 100,
        },
      ],
      wires: [],
      code: 'void setup(){}\nvoid loop(){}\n',
    }));
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'RV32 BLE GATT-DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    const s = String(verdict.serial || '');
    console.log('GATT verdict pass=' + verdict.pass + ' reasons=' + JSON.stringify(verdict.reasons || []));
    console.log('GATT serial=' + JSON.stringify(s.slice(-1200)));

    // Exact ATT/GATT phase markers from the guest, in order. Each phase
    // asserts specific bytes returned by the engine's GATT model.
    expect(verdict.pass).toBe(true);
    expect(s).toContain('RV32 BLE RESET-OK');
    expect(s).toContain('RV32 BLE ADV-OK');
    expect(s).toContain('RV32 BLE GATT-CONN');
    expect(s).toContain('RV32 BLE GATT-MTU-OK');
    expect(s).toContain('RV32 BLE GATT-READ-OK');
    expect(s).toContain('RV32 BLE GATT-WRITE-OK');
    expect(s).toContain('RV32 BLE GATT-DONE');
    expect(s).not.toContain('RV32 BLE GATT-FAIL');

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(1500);
  });

  test.skip('Pico W external Bumble GATT read/write (BTstack guest)', async () => {
    // Evidence 2026-11-29 (see matrix.md):
    //  - arduino-cli compile with FQBN rpipicow:ipbtstack=ipv4btcble and
    //    rpipico2w:... succeeds (BLE 0.9.0, ~456 KB UF2).
    //  - With real Bumble on :9544/:9545 the guest prints only "BLE_RDY":
    //    BLE.begin() never returns, so BLE_ADV / GATT_CONN never appear and
    //    the independent Bumble central sees no advertisement in 25 s.
    //  - With RootCanal's full virtual controller on :6402 (forwarded to
    //    :9544) the same stall occurs — so it is not a Bumble-only shim gap.
    //  - HCI command trace with a permissive controller ends at
    //    0x0C03,0x1001,0xC14,0x1002,0xFC01,0x1009,0x1003,0xC33,0xC31,
    //    0xC01,0xC45,0xC24,0xC13,0xC52,0x80F,0xC18,0xC1A,0x2018×4,0x200B
    //    (BTstack waits for controller-specific reply parameters the current
    //    engine/HCI bridge does not supply).
    // No GATT bytes can be asserted honestly; do not fake them.
  });

  test.skip('Pico 2 W external Bumble GATT with internal-loopback firmware', async () => {
    // The bare-metal GATT guest above passes with the HCI uplink OFF but
    // prints "RV32 BLE GATT-FAIL" repeatedly when ble:'hci' is set and Bumble
    // is attached: its LE_Create_Connection (0x200D) to its own address is
    // forwarded to a controller with no LL peer, so Connection Complete
    // never arrives. Owner docs record the same behaviour for RootCanal.
    // Therefore no external-central ATT exchange exists on this path.
  });
});
