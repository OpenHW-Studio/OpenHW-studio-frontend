import { test, expect } from '@playwright/test';

// High-level microbit.spi.write() on the real MicroPython guest, driving a
// host MAX7219 through the engine's SPIM2 bus. Unlike the bit-bang cell,
// this uses the SPI peripheral (P13 SCLK / P15 MOSI / P14 MISO).
const MP_MAIN = `
from microbit import spi, pin16, sleep
spi.init()
print("SPI_INIT_DONE")
pin16.write_digital(0)
sleep(20)
spi.write(bytes([0x0c,0x01,0x09,0x00,0x0b,0x07,0x0a,0x08,0x0f,0x00,0x01,0x7e,0x02,0x30]))
pin16.write_digital(1)
print("MP_SPI_HL_DONE")
`.trim() + '\n';

test.describe('micro:bit v2 MicroPython high-level SPI (MAX7219)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('guest spi.write() reaches the host MAX7219', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    await page.addInitScript(() => window.localStorage.setItem('openhw-tour-completed', 'true'));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => window.OpenHWE2E, null, { timeout: 90000 });

    const setup = await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'mb1', type: 'openhw-microbit-v2', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'mb1:P15', to: 'mx1:DIN' },
        { from: 'mb1:P13', to: 'mx1:CLK' },
        { from: 'mb1:P16', to: 'mx1:CS' },
        { from: 'mb1:3V3', to: 'mx1:VCC' },
        { from: 'mb1:GND', to: 'mx1:GND' },
      ],
      code: '// main.py installed below',
    }));
    expect(setup.ok).toBe(true);
    const setup2 = await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { mb1: mp } }), MP_MAIN);
    expect(setup2.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: ['mx1'], serialNeedle: 'MP_SPI_HL_DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('MP-SPI-HL reasons:', JSON.stringify(verdict.reasons || []));
    console.log('MP-SPI-HL serial tail:', JSON.stringify((verdict.serial || '').slice(-900)));
    expect(verdict.pass).toBe(true);
    expect(verdict.reasons || []).toEqual([]);
    expect(verdict.serial || '').toContain('MP_SPI_HL_DONE');
    const mx = (verdict.telemetry || []).find((t) => t.id === 'mx1');
    const custom = mx?.details?.custom || mx?.details?.metrics?.custom || {};
    console.log('MP-SPI-HL MAX7219:', JSON.stringify(custom).slice(0, 400));
    expect(custom.shutdown).toBe(false);
    expect(custom.matrix?.[0]).toBe(0x7e);
    expect(custom.matrix?.[1]).toBe(0x30);
    expect(errors).toEqual([]);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
