import { test, expect } from '@playwright/test';

// MicroPython ADC: host-injected analog counts must reach the guest's
// SAADC channel latch (CH[n].RESULT @ 0x610+4n) and the CODAL DMA result
// buffer. CODAL's NRF52ADCChannel needs one warm-up read to activate the
// channel before getSample() returns a converted value, so the script
// reads once, sleeps, then prints the observed 10-bit value.
//
// Host truth: a 50 % potentiometer on the 3.3 V rail drives 1650 mV into
// P0.02 (AIN0) -> 1877 raw 12-bit SAADC counts -> CODAL returns 1877/16
// = 117. With no wired analog source the board `adcMv` attr drives 600 mV
// -> 683 counts -> 42. Neither value can be produced by the guest alone.
const MP_MAIN = `
from microbit import pin0, sleep
pin0.read_analog()
sleep(200)
print("MP_ADC:", pin0.read_analog())
`.trim() + '\n';

const RUNS = [
  { tag: 'pot-50', attrs: {}, pot: true, expected: 117 },
  { tag: 'attr-600mV', attrs: { adcMv: 600 }, pot: false, expected: 42 },
];

test.describe('micro:bit v2 MicroPython ADC (pin0.read_analog)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  for (const run of RUNS) {
    test(`guest observes the host analog source (${run.tag})`, async ({ page }) => {
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
      await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(8000);
      await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

      const components = [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { env: 'micropython', ...run.attrs }, x: 100, y: 100 },
      ];
      const wires = [];
      if (run.pot) {
        components.push({ id: 'pot1', type: 'openhw-potentiometer', attrs: { value: 50 }, x: 450, y: 120 });
        wires.push(
          { from: 'mb1:P0', to: 'pot1:SIG' },
          { from: 'mb1:3V3', to: 'pot1:1' },
          { from: 'mb1:GND', to: 'pot1:3' },
        );
      }
      const setup = await page.evaluate(({ components, wires }) => window.OpenHWE2E.setupCircuit({
        components, wires, code: '// main.py installed below',
      }), { components, wires });
      expect(setup.ok).toBe(true);
      const setup2 = await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { mb1: mp } }), MP_MAIN);
      expect(setup2.ok).toBe(true);

      const verdict = await page.evaluate(() => window.OpenHWE2E.run({
        forMs: 90000, selectTelemetry: ['mb1'], serialNeedle: 'MP_ADC:', telemetryMode: 'detail',
      }));
      expect(verdict.ok).toBe(true);
      console.log('MP-ADC reasons:', JSON.stringify(verdict.reasons || []));
      console.log('MP-ADC serial tail:', JSON.stringify((verdict.serial || '').slice(-500)));
      expect(verdict.pass).toBe(true);
      expect(verdict.reasons || []).toEqual([]);
      const m = /MP_ADC:\s*(\d+)/.exec(verdict.serial || '');
      expect(m, `guest must print a converted value (${run.tag})`).toBeTruthy();
      const observed = Number(m[1]);
      console.log('MP-ADC observed:', observed, 'expected:', run.expected);
      expect(observed).toBe(run.expected);
      expect(errors).toEqual([]);
      await page.evaluate(() => window.OpenHWE2E.stop());
      await page.waitForTimeout(2000);
    });
  }
});
