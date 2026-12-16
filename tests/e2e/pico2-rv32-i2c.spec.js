import { test, expect } from '@playwright/test';

// Pico 2 RV32 (Hazard3) I2C0 -> SSD1306 OLED (host model truth).
// Closes the RV32 I2C gap in matrix.md: arduino-pico 6.0.0 RISC-V port
// drives Wire on GP4 (SDA) / GP5 (SCL) to SSD1306 0x3C and renders pixels
// on the host OLED model (liveOop.oled1.vramFillPercent > 0).
const CODE = `#include <Arduino.h>
#include <Wire.h>

static void sendCmd(uint8_t c) {
  Wire.beginTransmission(0x3C);
  Wire.write((uint8_t)0x00);
  Wire.write(c);
  Wire.endTransmission();
}

void setup() {
  Serial1.begin(115200);
  Serial1.println("RV32_I2C_START");
  Serial1.flush();
  delay(50);
  Wire.setSDA(4);
  Wire.setSCL(5);
  Wire.begin();
  Wire.beginTransmission(0x3C);
  uint8_t ack = Wire.endTransmission();
  Serial1.print("RV32_I2C_ACK:");
  Serial1.println(ack);
  const uint8_t init[] = {
    0xAE, 0xD5, 0x80, 0xA8, 0x3F, 0xD3, 0x00, 0x40,
    0x8D, 0x14, 0x20, 0x00, 0xA1, 0xC8, 0xDA, 0x12,
    0x81, 0xCF, 0xD9, 0xF1, 0xDB, 0x40, 0xA4, 0xA6, 0xAF,
  };
  for (uint8_t i = 0; i < sizeof(init); i++) sendCmd(init[i]);
  sendCmd(0x21); sendCmd(0); sendCmd(127);
  sendCmd(0x22); sendCmd(0); sendCmd(7);
  for (int p = 0; p < 2; p++) {
    Wire.beginTransmission(0x3C);
    Wire.write((uint8_t)0x40);
    for (int i = 0; i < 16; i++) Wire.write((uint8_t)0xFF);
    Wire.endTransmission();
  }
  Serial1.println("RV32_I2C_OK");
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

  test('RV32 Wire drives SSD1306 OLED pixels on host model', async ({ page }) => {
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
    expect(verdict.serial || '').toContain('RV32_I2C_OK');
    const oled = (verdict.liveOop || {}).oled1 || {};
    expect(Number(oled.vramFillPercent || 0)).toBeGreaterThan(0);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
