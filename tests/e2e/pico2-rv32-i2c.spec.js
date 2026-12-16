import { test, expect } from '@playwright/test';

// Pico 2 RV32 (Hazard3) I2C0 -> SSD1306 OLED (host model truth).
// Note: Pico UART0 drops bytes in the first ~500ms after boot (early-byte
// race documented in pico2.spec.js), so we delay(600) before printing
// RV32_BOOT_OK and entering i2c_init() / i2c_write_blocking().
const CODE = `#include <Arduino.h>
#include <hardware/i2c.h>
#include <hardware/gpio.h>

static int sendCmd(uint8_t c) {
  uint8_t buf[2] = { 0x00, c };
  return i2c_write_blocking(i2c0, 0x3C, buf, 2, false);
}

void setup() {
  Serial1.begin(115200);
  delay(600);
  Serial1.println("RV32_BOOT_OK");
  Serial1.flush();

  i2c_init(i2c0, 100000);
  gpio_set_function(4, GPIO_FUNC_I2C);
  gpio_set_function(5, GPIO_FUNC_I2C);
  gpio_pull_up(4);
  gpio_pull_up(5);

  const uint8_t init[] = {
    0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40,
    0x8D, 0x14, 0x20, 0x00, 0xA1, 0xC8, 0xDA, 0x12,
    0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF,
  };
  int ack = sendCmd(init[0]);
  Serial1.print("RV32_I2C_ACK:");
  Serial1.println(ack);
  Serial1.flush();

  for (uint8_t i = 1; i < sizeof(init); i++) sendCmd(init[i]);
  sendCmd(0x21); sendCmd(0); sendCmd(127);
  sendCmd(0x22); sendCmd(0); sendCmd(7);
  for (int p = 0; p < 2; p++) {
    uint8_t data[17];
    data[0] = 0x40;
    for (int i = 1; i <= 16; i++) data[i] = 0xFF;
    i2c_write_blocking(i2c0, 0x3C, data, 17, false);
  }
  Serial1.println("RV32_I2C_OK");
  Serial1.flush();
}

void loop() {
  Serial1.println("RV32_I2C_TICK");
  delay(500);
}
`;

test.describe('Pico 2 RV32 I2C (SSD1306 OLED)', () => {
  test.setTimeout(300000);

  test.beforeEach(async ({ page }) => {
    await page.routeWebSocket(/.*/, (ws) => {
      if (ws.url().includes('localhost:5173') || ws.url().includes('127.0.0.1:5173')) {
        return;
      }
      ws.connectToServer();
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
  });

  test('RV32 I2C0 drives SSD1306 OLED pixels on host model', async ({ page }) => {
    const errors = [];
    const logs = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.text().includes('PicoRunner')) {
        logs.push(`[${msg.type()}] ${msg.text()}`);
      }
    });

    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
    await page.waitForTimeout(2000);

    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'b1', type: 'openhw-pico-2', attrs: { arch: 'rv32' }, x: 100, y: 100 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 480, y: 120 },
      ],
      wires: [
        { from: 'b1:3V3', to: 'oled1:VCC' },
        { from: 'b1:GND', to: 'oled1:GND' },
        { from: 'b1:GP4', to: 'oled1:SDA' },
        { from: 'b1:GP5', to: 'oled1:SCL' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000, serialNeedle: 'RV32_I2C_TICK', telemetryMode: 'detail',
      selectTelemetry: ['oled1'],
    }));
    console.log('RV32_I2C verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('RV32_I2C serial:', JSON.stringify(String(verdict.serial || '').slice(0, 400)));
    if (errors.length) console.log('RV32_I2C pageerrors:', errors.slice(0, 5));
    if (logs.length) console.log('RV32_I2C console:', logs.slice(0, 10));

    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('RV32_I2C_OK');

    const oledEntry = (verdict.telemetry || []).find((t) => t.id === 'oled1');
    const ocustom = oledEntry?.details?.custom || oledEntry?.details?.metrics?.custom || {};
    const fill = Number(ocustom.vramFillPercentage ?? (verdict.liveOop || {}).oled1?.vramFillPercent ?? 0);
    expect(fill).toBeGreaterThan(0);

    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
