import { test, expect } from '@playwright/test';

// Pico 2 RV32 (Hazard3) I2C0 -> SSD1306 OLED (host model truth).
// Uses pico-sdk <hardware/i2c.h> directly (avoiding C++ TwoWire static
// constructors) and prints RV32_BOOT_OK + Serial1.flush() before i2c_init()
// so boot vs I2C behavior is unambiguously observable on Serial1.
const CODE = `#include <Arduino.h>
#include <hardware/i2c.h>
#include <hardware/gpio.h>

static int sendCmd(uint8_t c) {
  uint8_t buf[2] = { 0x00, c };
  return i2c_write_blocking(i2c0, 0x3C, buf, 2, false);
}

void setup() {
  Serial1.begin(115200);
  Serial1.println("RV32_BOOT_OK");
  Serial1.flush();
  delay(50);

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
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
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
      forMs: 45000, serialNeedle: 'RV32_I2C_OK', telemetryMode: 'detail',
      selectTelemetry: ['oled1'],
    }));
    console.log('RV32_I2C verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('RV32_I2C serial:', JSON.stringify(String(verdict.serial || '').slice(0, 400)));
    expect(verdict.ok).toBe(true);
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('RV32_BOOT_OK');
    expect(verdict.serial || '').toContain('RV32_I2C_OK');
    const oled = (verdict.liveOop || {}).oled1 || {};
    expect(Number(oled.vramFillPercent || 0)).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
