import { test, expect } from '@playwright/test';

const OLED_SKETCH = [
  '#include <Wire.h>',
  '#include <Adafruit_GFX.h>',
  '#include <Adafruit_SSD1306.h>',
  'Adafruit_SSD1306 d(128, 64, &Wire, -1);',
  'void setup() {',
  '  Serial.begin(115200);',
  '  Wire.begin(6, 7);',
  '  if (!d.begin(SSD1306_SWITCHCAPVCC, 0x3C)) { Serial.println("C3_OLED_FAIL"); for(;;); }',
  '  d.clearDisplay();',
  '  d.setTextSize(2);',
  '  d.setTextColor(SSD1306_WHITE);',
  '  d.setCursor(8, 24);',
  '  d.println("Hello!");',
  '  d.display();',
  '  Serial.println("C3_OLED_OK");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

const TFT_SKETCH = [
  '#include <SPI.h>',
  '#include "Adafruit_GFX.h"',
  '#include "Adafruit_ILI9341.h"',
  '#define TFT_DC 9',
  '#define TFT_CS 10',
  '#define TFT_RST 8',
  'Adafruit_ILI9341 tft(TFT_CS, TFT_DC, TFT_RST);',
  'void setup() {',
  '  Serial.begin(115200);',
  '  tft.begin();',
  '  tft.setRotation(0);',
  '  tft.fillScreen(ILI9341_BLACK);',
  '  tft.setCursor(30, 60);',
  '  tft.setTextColor(ILI9341_WHITE);',
  '  tft.setTextSize(2);',
  '  tft.println("OpenHW Studio");',
  '  Serial.println("C3_TFT_OK");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

const LCD_SKETCH = [
  '#include <Wire.h>',
  '#include <LiquidCrystal_I2C.h>',
  'LiquidCrystal_I2C lcd(0x27, 16, 2);',
  'void setup() {',
  '  Serial.begin(115200);',
  '  Wire.begin(6, 7);',
  '  lcd.init();',
  '  lcd.backlight();',
  '  lcd.setCursor(0, 0);',
  '  lcd.print("Hello ESP32-C3");',
  '  Serial.println("C3_LCD_OK");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

const N5110_SKETCH = [
  '#include <SPI.h>',
  '#define PIN_SCE 10',
  '#define PIN_DC 9',
  '#define PIN_RST 8',
  'void ncmd(uint8_t c){digitalWrite(PIN_DC,LOW);digitalWrite(PIN_SCE,LOW);SPI.transfer(c);digitalWrite(PIN_SCE,HIGH);}',
  'void ndat(uint8_t d){digitalWrite(PIN_DC,HIGH);digitalWrite(PIN_SCE,LOW);SPI.transfer(d);digitalWrite(PIN_SCE,HIGH);}',
  'void setup() {',
  '  Serial.begin(115200);',
  '  pinMode(PIN_SCE,OUTPUT); pinMode(PIN_DC,OUTPUT); pinMode(PIN_RST,OUTPUT);',
  '  digitalWrite(PIN_SCE,HIGH); digitalWrite(PIN_RST,LOW); delay(20); digitalWrite(PIN_RST,HIGH);',
  '  SPI.begin(4, 5, 6, PIN_SCE);',
  '  ncmd(0x21); ncmd(0xB0); ncmd(0x04); ncmd(0x14); ncmd(0x20); ncmd(0x0C);',
  '  ncmd(0x80); ncmd(0x40);',
  '  for(int i=0;i<84;i++) ndat(0xFF);',
  '  Serial.println("C3_N5110_OK");',
  '}',
  'void loop() { delay(1000); }',
].join('\n');

test.describe('ESP32-C3 displays (OLED + SPI ILI9341)', () => {
  test.setTimeout(240000);

  test.beforeEach(async ({ page }) => {
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) console.log('C3_WORKER:', t.slice(0, 300));
    });
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(6000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  });

  test('ESP32-C3 + SSD1306 OLED renders text', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'c3_1', type: 'openhw-esp32c3', attrs: {}, x: 100, y: 100 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'c3_1:GPIO6', to: 'oled1:SDA' },
        { from: 'c3_1:GPIO7', to: 'oled1:SCL' },
        { from: 'c3_1:3V3', to: 'oled1:VCC' },
        { from: 'c3_1:GND1', to: 'oled1:GND' },
      ],
      code,
    }), OLED_SKETCH);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000,
      selectTelemetry: ['oled1'],
      serialNeedle: 'C3_OLED_OK',
      telemetryMode: 'detail',
    }));
    console.log('C3_OLED_VERDICT:', JSON.stringify({
      ok: verdict.ok,
      pass: verdict.pass,
      reasons: verdict.reasons,
      serialLines: verdict.serialLines,
    }));
    const oled = (verdict.telemetry || []).find((t) => t.id === 'oled1');
    const custom = oled?.details?.custom || oled?.details?.metrics?.custom || {};
    const state = oled?.details?.state || {};
    const lit = Array.from(state.vram || []).filter((b) => b).length;
    console.log('C3_OLED_HOST:', JSON.stringify({
      fill: custom.vramFillPercentage,
      displayOn: custom.displayOn,
      i2cRxBytes: state.i2cRxBytes,
      vramLitBytes: lit,
    }));
    await page.screenshot({ path: '.tmp-vitest/c3-oled.png' });
    expect(verdict.pass).toBe(true);
    expect(lit).toBeGreaterThan(20);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32-C3 + ILI9341 SPI TFT renders text', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'c3_1', type: 'openhw-esp32c3', attrs: {}, x: 100, y: 100 },
        { id: 'tft1', type: 'openhw-ili9341', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'c3_1:GPIO10', to: 'tft1:CS' },
        { from: 'c3_1:GPIO8', to: 'tft1:RESET' },
        { from: 'c3_1:GPIO9', to: 'tft1:DC' },
        { from: 'c3_1:GPIO6', to: 'tft1:MOSI' },
        { from: 'c3_1:GPIO4', to: 'tft1:SCK' },
        { from: 'c3_1:GPIO5', to: 'tft1:MISO' },
        { from: 'c3_1:3V3', to: 'tft1:LED' },
        { from: 'c3_1:3V3', to: 'tft1:VCC' },
        { from: 'c3_1:GND1', to: 'tft1:GND' },
      ],
      code,
    }), TFT_SKETCH);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000,
      selectTelemetry: ['tft1'],
      serialNeedle: 'C3_TFT_OK',
      telemetryMode: 'detail',
    }));
    console.log('C3_TFT_VERDICT:', JSON.stringify({
      ok: verdict.ok,
      pass: verdict.pass,
      reasons: verdict.reasons,
      serialLines: verdict.serialLines,
    }));
    const tft = (verdict.telemetry || []).find((t) => t.id === 'tft1');
    const custom = tft?.details?.custom || tft?.details?.metrics?.custom || {};
    const state = tft?.details?.state || {};
    console.log('C3_TFT_HOST:', JSON.stringify({
      writeCount: custom.writeCount,
      vramFillPercentage: custom.vramFillPercentage,
      powerOn: state.powerOn,
      spiRxBytes: state.spiRxBytes,
      lastCommand: state.lastCommand,
    }));
    await page.screenshot({ path: '.tmp-vitest/c3-tft.png' });
    expect(verdict.pass).toBe(true);
    expect(Number(custom.writeCount ?? 0)).toBeGreaterThan(1000);
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32-C3 + LCD1602 I2C renders text', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'c3_1', type: 'openhw-esp32c3', attrs: {}, x: 100, y: 100 },
        { id: 'lcd1', type: 'openhw-lcd1602-i2c', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'c3_1:GPIO6', to: 'lcd1:SDA' },
        { from: 'c3_1:GPIO7', to: 'lcd1:SCL' },
        { from: 'c3_1:3V3', to: 'lcd1:VCC' },
        { from: 'c3_1:GND1', to: 'lcd1:GND' },
      ],
      code,
    }), LCD_SKETCH);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000,
      selectTelemetry: ['lcd1'],
      serialNeedle: 'C3_LCD_OK',
      telemetryMode: 'detail',
    }));
    const lcd = (verdict.telemetry || []).find((t) => t.id === 'lcd1');
    const custom = lcd?.details?.custom || lcd?.details?.metrics?.custom || {};
    const state = lcd?.details?.state || {};
    console.log('C3_LCD_HOST:', JSON.stringify({
      pass: verdict.pass,
      backlight: state.backlight,
      displayOn: state.displayOn,
      text: custom.text || state.lines || state.displayText,
      summary: String(lcd?.summary || '').slice(0, 160),
    }));
    await page.screenshot({ path: '.tmp-vitest/c3-lcd.png' });
    expect(verdict.pass).toBe(true);
    expect(String(lcd?.summary || '') + JSON.stringify(state) + JSON.stringify(custom)).toContain('Hello ESP32-C3');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });

  test('ESP32-C3 + Nokia 5110 SPI renders pixels', async ({ page }) => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'c3_1', type: 'openhw-esp32c3', attrs: {}, x: 100, y: 100 },
        { id: 'n5110_1', type: 'openhw-nokia-5110', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'c3_1:GPIO10', to: 'n5110_1:SCE' },
        { from: 'c3_1:GPIO8', to: 'n5110_1:RST' },
        { from: 'c3_1:GPIO9', to: 'n5110_1:DC' },
        { from: 'c3_1:GPIO6', to: 'n5110_1:DN' },
        { from: 'c3_1:GPIO4', to: 'n5110_1:SCLK' },
        { from: 'c3_1:3V3', to: 'n5110_1:VCC' },
        { from: 'c3_1:3V3', to: 'n5110_1:LED' },
        { from: 'c3_1:GND1', to: 'n5110_1:GND' },
      ],
      code,
    }), N5110_SKETCH);
    expect(setup.ok).toBe(true);

    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 45000,
      selectTelemetry: ['n5110_1'],
      serialNeedle: 'C3_N5110_OK',
      telemetryMode: 'detail',
    }));
    const n5 = (verdict.telemetry || []).find((t) => t.id === 'n5110_1');
    const custom = n5?.details?.custom || n5?.details?.metrics?.custom || {};
    const state = n5?.details?.state || {};
    console.log('C3_N5110_HOST:', JSON.stringify({
      pass: verdict.pass,
      fill: custom.vramFillPercentage,
      displayMode: custom.displayMode,
      summary: String(n5?.summary || '').slice(0, 160),
    }));
    await page.screenshot({ path: '.tmp-vitest/c3-n5110.png' });
    expect(verdict.pass).toBe(true);
    expect(String(n5?.summary || '') + String(state.fbStr || '')).toContain('ffffffffffffffff');
    await page.evaluate(() => window.OpenHWE2E.stop());
  });
});

