import { test, expect } from '@playwright/test';

// Deterministic two-ray ground-reflection + channel-dependent air model.
// The guest firmware asks for RSSI over the SoftDevice SVC face; the host
// publishes the same model snapshot (distance, channel, frequency, loss,
// RSSI) from the engine. Two configurations must yield DIFFERENT numeric
// values that agree between guest and host. This is a reproducible link
// budget approximation — not random fading, spectrum analysis or silicon
// radio timing.
const FW = '/firmware/microbit/ble_phys_fw.bin';
const CASES = [
  { tag: 'near-ch0', distance: 1, channel: 0 },
  { tag: 'far-ch39', distance: 40, channel: 39 },
];

test.describe('micro:bit v2 BLE two-ray air model', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  const observed = [];
  for (const c of CASES) {
    test(`RSSI tracks distance/channel (${c.tag})`, async ({ page }) => {
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(8000);
      await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

      const setup = await page.evaluate((args) => window.OpenHWE2E.setupCircuit({
        components: [
          { id: 'mb1', type: 'openhw-microbit-v2', attrs: {
            firmware: args.fw, bleDistanceM: args.distance, bleChannel: args.channel,
          }, x: 100, y: 100 },
        ],
        wires: [], code: '// fixed BLE physics firmware',
      }), { fw: FW, distance: c.distance, channel: c.channel });
      expect(setup.ok).toBe(true);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, selectTelemetry: ['mb1'], serialNeedle: 'P:ALL-OK', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      const serial = String(verdict.serial || '');
      console.log('MULTIPATH serial:', c.tag, JSON.stringify(serial));
      expect(verdict.pass).toBe(true);
      expect(verdict.reasons || []).toEqual([]);
      const m = /P:RSSI:([0-9A-F]{2})/.exec(serial);
      expect(m, 'guest printed an RSSI byte').toBeTruthy();
      const raw = parseInt(m[1], 16);
      const guestRssi = raw > 127 ? raw - 256 : raw;

      const st = (verdict.liveOop || {}).mb1 || {};
      const model = st.bleAirModel || [];
      console.log('MULTIPATH host model:', c.tag, JSON.stringify(model), 'guest', guestRssi);
      expect(model.length).toBe(8);
      expect(model[0]).toBe(0); // derived (no explicit dB override)
      expect((model[1] | (model[2] << 8))).toBe(c.distance);
      expect(model[3]).toBe(c.channel);
      expect(model[4] | (model[5] << 8)).toBe(c.channel <= 36 ? 2402 + 2 * c.channel : [2402, 2426, 2480][c.channel - 37]);
      expect(guestRssi).toBe(model[7] > 127 ? model[7] - 256 : model[7]);
      observed.push({ tag: c.tag, loss: model[6], rssi: guestRssi });
      expect(errors).toEqual([]);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  }

  test('the two configurations differ numerically', async () => {
    console.log('MULTIPATH observed:', JSON.stringify(observed));
    expect(observed.length).toBe(2);
    expect(observed[0].loss).not.toBe(observed[1].loss);
    expect(observed[0].rssi).not.toBe(observed[1].rssi);
  });
});
