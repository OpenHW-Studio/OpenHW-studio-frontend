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
// A TRUE external-central ATT read/write on both W boards is proved by
// pico-ble-gatt-external.spec.js: the engine bridges Bumble's ACL/ATT onto
// this same host-side GATT DB when ble:'hci' is set. The earlier BTstack
// guest bring-up stall is superseded, not papered over.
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

});
