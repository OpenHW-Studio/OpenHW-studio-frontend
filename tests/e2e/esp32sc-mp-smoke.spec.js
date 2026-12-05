import { test, expect } from '@playwright/test';

const MP_BLINK = [
  'from machine import Pin',
  'import time',
  'led = Pin(2, Pin.OUT)',
  'for i in range(4):',
  '    led.value(i % 2)',
  '    print("MP_SC_BLINK:", i, led.value())',
  '    time.sleep(0.2)',
  'print("MP_SC_BLINK_DONE")',
].join('\n');

const MP_LCD1602 = [
  'from machine import I2C, Pin',
  'i2c = I2C(0, scl=Pin(22), sda=Pin(21), freq=100000)',
  'print("MP_SC_LCD_SCAN:", i2c.scan())',
  'ADDR = 0x27',
  'def pulse(b):',
  '    i2c.writeto(ADDR, bytes([b | 0x0C]))',
  '    i2c.writeto(ADDR, bytes([b | 0x08]))',
  'def cmd(c):',
  '    pulse(c & 0xF0)',
  '    pulse((c << 4) & 0xF0)',
  'def putc(ch):',
  '    v = ord(ch)',
  '    pulse((v & 0xF0) | 0x01)',
  '    pulse(((v << 4) & 0xF0) | 0x01)',
  'for nibble in (0x30, 0x30, 0x30, 0x20): pulse(nibble)',
  'for c in (0x28, 0x0C, 0x06, 0x01): cmd(c)',
  'for ch in "HiSCMP": putc(ch)',
  'print("MP_SC_LCD_DONE")',
].join('\n');

test.describe('ESP32SC MicroPython Smoke', () => {
  test.setTimeout(240000);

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

  test('openhw-esp32sc MP LED Blink', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'led1', type: 'openhw-led', attrs: { color: 'red' }, x: 350, y: 100 },
      ],
      wires: [
        { from: 'esp1:2', to: 'led1:A' },
        { from: 'esp1:GND.1', to: 'led1:C' },
      ],
      code: '//mp',
    }));
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_BLINK);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['led1'], serialNeedle: 'MP_SC_BLINK_DONE', telemetryMode: 'detail',
    }));
    console.log('MP_SC_BLINK serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('MP_SC_BLINK_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('openhw-esp32sc MP I2C LCD1602', async ({ page }) => {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(7000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.evaluate(() => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'esp1', type: 'openhw-esp32sc', attrs: { env: 'micropython' }, x: 100, y: 100 },
        { id: 'lcd1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'esp1:21', to: 'lcd1:SDA' },
        { from: 'esp1:22', to: 'lcd1:SCL' },
        { from: 'esp1:3V3', to: 'lcd1:VCC' },
        { from: 'esp1:GND.1', to: 'lcd1:GND' },
      ],
      code: '//mp',
    }));
    await page.evaluate((mp) => window.OpenHWE2E.setupCircuitBoards({ extra: { esp1: mp } }), MP_LCD1602);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['lcd1'], serialNeedle: 'MP_SC_LCD_DONE', telemetryMode: 'detail',
    }));
    console.log('MP_SC_LCD serial:', JSON.stringify(verdict.serial || ''));
    expect(verdict.serial || '').toContain('MP_SC_LCD_DONE');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

