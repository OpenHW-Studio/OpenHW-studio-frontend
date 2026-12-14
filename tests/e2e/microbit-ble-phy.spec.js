import { test, expect } from '@playwright/test';

// Deterministic virtual-air physics + pairing flow on the owner SVC face.
// Fixed image `ble_phys_fw.c/.bin` (owner blinky/) runs CONNECT ->
// RSSI_GET -> AUTHENTICATE -> CONN_SEC_GET. The host sets path loss to
// 57 dB (board attr), answers RSSI with TX dBm - loss (clamped like the
// owner's `radio_air_rssi_dbm`) and completes JustWorks pairing with
// deterministic bond keys. The guest prints the RSSI byte and security
// mode it actually observed; the runner publishes the same numbers as
// host truth. This models free-space path loss only — not RF multipath,
// spectrum, or silicon radio timing.
const FW = '/firmware/microbit/ble_phys_fw.bin';

test.describe('micro:bit v2 BLE link budget + pairing (virtual air)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('host path loss and bond keys reach the guest', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate((fw) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { firmware: fw, blePathLossDb: 57 }, x: 100, y: 100 },
      ],
      wires: [],
      code: '// fixed BLE physics firmware',
    }), FW);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['mb1'], serialNeedle: 'P:ALL-OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    const serial = String(verdict.serial || '');
    console.log('PHY serial:', JSON.stringify(serial));
    console.log('PHY reasons:', JSON.stringify(verdict.reasons || []));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    // Guest observed the host-computed link budget and pairing state.
    expect(serial).toContain('P:connected:OK');
    expect(serial).toContain('P:RSSI:C7'); // -57 dBm as u8
    expect(serial).toContain('P:pairing:OK');
    expect(serial).toContain('P:SEC:21');  // encrypted after pairing
    expect(serial).toContain('P:ALL-OK');

    const st = (verdict.liveOop || {}).mb1 || {};
    console.log('PHY host state:', JSON.stringify({
      blePathLossDb: st.blePathLossDb, bleRssiDbm: st.bleRssiDbm,
      bleBondHasKeys: st.bleBondHasKeys, bleBondKeyBytes: st.bleBondKeyBytes?.length,
      bleConnHandles: st.bleConnHandles,
    }));
    expect(st.blePathLossDb).toBe(57);
    expect(st.bleRssiDbm).toBe(-57);
    expect(st.bleBondHasKeys).toBe(true);
    expect(st.bleBondKeyBytes?.length).toBe(58); // LTK+IRK+CSRK+master_id
    expect(st.bleConnHandles.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
