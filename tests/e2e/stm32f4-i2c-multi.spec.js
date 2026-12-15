import { test, expect } from '@playwright/test';

// F4 multi-slave I2C (live): Disco F407 I2C1 (PB7 SDA / PB6 SCL) carries TWO
// slaves at once — SSD1306 OLED @0x3C and LCD2004 backpack @0x27, both wired
// to the shared bus. The runner must collect both addresses, register one
// tap spec per address on I2C1 (owner-guarded), and route each transaction
// to its claimed slave only. Sketch draws the OLED and prints the LCD in
// one setup(); both device proofs must land in the same run.
test.describe('STM32F4 multi-slave I2C1 (OLED + LCD2004)', () => {
  test.setTimeout(240000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('OLED 0x3C and LCD 0x27 both served on shared I2C1', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    const code = [
      '#include <Wire.h>',
      '#include <Adafruit_GFX.h>',
      '#include <Adafruit_SSD1306.h>',
      '#include <LiquidCrystal_I2C.h>',
      'Adafruit_SSD1306 d(128,64,&Wire,-1);',
      'LiquidCrystal_I2C lcd(0x27,20,4);',
      'void setup(){Serial.begin(9600);Serial.println("MULTI_READY");delay(500);Wire.begin();',
      'bool ok=d.begin(SSD1306_SWITCHCAPVCC,0x3C);Serial.print("MULTI_OLED_BEGIN:");Serial.println(ok?1:0);',
      'd.clearDisplay();d.setTextSize(2);d.setTextColor(SSD1306_WHITE);d.setCursor(0,0);d.println("HiF4");d.display();',
      'Serial.println("MULTI_OLED_DRAWN");',
      'lcd.init();lcd.backlight();lcd.setCursor(0,0);lcd.print("HelloMulti");lcd.setCursor(0,1);lcd.print("Bus2");',
      'Serial.println("MULTI_LCD_DONE");}',
      'void loop(){Serial.println("MULTI_TICK");delay(1000);}',
    ].join('\n');
    const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'f41', type: 'openhw-stm32f4', attrs: {}, x: 100, y: 100 },
        { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 450, y: 80 },
        { id: 'lcd1', type: 'openhw-lcd2004-i2c', attrs: {}, x: 450, y: 260 },
      ],
      wires: [
        { from: 'f41:PB7', to: 'oled1:SDA' },
        { from: 'f41:PB6', to: 'oled1:SCL' },
        { from: 'f41:PB7', to: 'lcd1:SDA' },
        { from: 'f41:PB6', to: 'lcd1:SCL' },
        { from: 'f41:3V3', to: 'oled1:VCC' },
        { from: 'f41:SWD_GND', to: 'oled1:GND' },
        { from: 'f41:3V3', to: 'lcd1:VCC' },
        { from: 'f41:SWD_GND', to: 'lcd1:GND' },
      ],
      code: c,
    }), code);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 30000, selectTelemetry: ['oled1', 'lcd1'], serialNeedle: 'MULTI_READY', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('MULTI-I2C reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('MULTI-I2C serial:', JSON.stringify((verdict.serial || '').slice(0, 400)));
    expect(verdict.pass).toBe(true);
    expect(verdict.serial || '').toContain('MULTI_OLED_DRAWN');
    expect(verdict.serial || '').toContain('MULTI_LCD_DONE');
    const oled = (verdict.telemetry || []).find((t) => t.id === 'oled1');
    expect(oled).toBeTruthy();
    const ocustom = oled.details?.custom || oled.details?.metrics?.custom || {};
    console.log('MULTI-OLED vramFill:', ocustom.vramFillPercentage);
    expect(Number(ocustom.vramFillPercentage ?? NaN)).toBeGreaterThan(0);
    const lcdLines = (((verdict.liveOop || {}).lcd1 || {}).lines || []).join('\n');
    console.log('MULTI-LCD liveOop lines:', JSON.stringify(lcdLines.slice(0, 80)));
    expect(lcdLines.includes('HelloMulti')).toBe(true);
    expect(lcdLines.includes('Bus2')).toBe(true);
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
