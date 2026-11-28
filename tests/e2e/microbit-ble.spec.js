import { test, expect } from '@playwright/test';

// micro:bit v2 BLE via the owner SoftDevice SVC face and its built-in
// virtual-air peer. Fixed bin `c_ble_face.bin` (750 B, owner
// blinky/ble_fw/) is the smallest BLE-enabled image in the owner tree:
// ENABLE (SVC 0x60) -> GAP CONNECT (0x8C) -> EVT_GET CONNECTED ->
// GATTC READ (0x96) of battery handle 0x13 -> EVT_GET READ_RSP.
//
// Host truth is not the guest's own marker: the runner resolves the
// staged GapConnect job with a real connection handle and answers the
// staged GattcRead with the host battery level (87). Board telemetry
// exposes both the job count and the live link handles, and the guest's
// `C:rsp:OK` can only happen if that host byte reached its READ_RSP.
const FW = '/firmware/microbit/c_ble_face.bin';

test.describe('micro:bit v2 BLE (S132 SVC face, virtual air peer)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('guest CONNECT + GATT READ are resolved by the host air peer', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate((fw) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { firmware: fw }, x: 100, y: 100 },
      ],
      wires: [],
      code: '// fixed BLE firmware (FIXEDBIN)',
    }), FW);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 30000, selectTelemetry: ['mb1'], serialNeedle: 'C:ALL-OK', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('MB-BLE reasons:', JSON.stringify(verdict.reasons || []));
    const serial = String(verdict.serial || '');
    console.log('MB-BLE serial:', JSON.stringify(serial));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    // Guest-side GATT evidence (the compiled image drained READ_RSP=87).
    expect(serial).toContain('C:enable:OK');
    expect(serial).toContain('C:connected:OK');
    expect(serial).toContain('C:read:OK');
    expect(serial).toContain('C:rsp:OK');
    expect(serial).toContain('C:ALL-OK');
    expect(serial).not.toContain('C:SOME-FAIL');

    // Host-side truth: jobs staged by the guest and answered by the runner.
    const mb = (verdict.telemetry || []).find((t) => t.id === 'mb1');
    const st = mb?.details?.state || {};
    console.log('MB-BLE host state:', JSON.stringify({
      bleEnabled: st.bleEnabled, bleConnHandles: st.bleConnHandles,
      bleJobs: st.bleJobs, bleLastConn: st.bleLastConn, bleBatt: st.bleBatt,
    }));
    expect(st.bleEnabled).toBe(true);
    expect(Array.isArray(st.bleConnHandles)).toBe(true);
    expect(st.bleConnHandles.length).toBeGreaterThan(0);
    expect(st.bleLastConn).toBeGreaterThanOrEqual(0);
    expect(st.bleJobs).toBeGreaterThanOrEqual(2);
    expect(st.bleBatt).toBe(87);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
