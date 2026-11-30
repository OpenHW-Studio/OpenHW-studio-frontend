import { test, expect } from '@playwright/test';

// USER REPRODUCTION — classic ESP32 DevKit (openhw-esp32sc, esp32sim engine)
// + SSD1306 OLED on the board's default I2C pins (SDA GPIO21, SCL GPIO22,
// VCC 3V3, GND). The guest sketch writes "Hello!" at 0x3C through Wire.
//
// Host truth is the SSD1306 model's VRAM fill / displayOn and the guest's
// serial needle — never a weakened serial-only assertion. Console lines from
// the worker are kept as bridge evidence.
const SKETCH = [
  '#include <Wire.h>',
  '#include <Adafruit_GFX.h>',
  '#include <Adafruit_SSD1306.h>',
  'Adafruit_SSD1306 d(128,64,&Wire,-1);',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("SC_OLED_SETUP");',
  '  if(!d.begin(SSD1306_SWITCHCAPVCC,0x3C)){Serial.println("SC_OLED_BEGIN_FAIL");for(;;);}',
  '  d.clearDisplay(); d.setTextSize(2); d.setTextColor(SSD1306_WHITE); d.setCursor(0,0);',
  '  d.println("Hello!"); d.display();',
  '  Serial.println("SC_OLED_HELLO");',
  '}',
  'void loop(){delay(1000);}',
].join('\n');

const CIRCUIT = {
  components: [
    { id: 'board1', type: 'openhw-esp32sc', attrs: {}, x: 100, y: 100 },
    { id: 'oled1', type: 'openhw-ssd1306-oled', attrs: {}, x: 450, y: 120 },
  ],
  wires: [
    { from: 'board1:21', to: 'oled1:SDA' },
    { from: 'board1:22', to: 'oled1:SCL' },
    { from: 'board1:3V3', to: 'oled1:VCC' },
    { from: 'board1:GND.1', to: 'oled1:GND' },
  ],
  code: SKETCH,
};

function oledFrom(snap) {
  const oled = (snap?.telemetry || []).find((t) => String(t.id) === 'oled1');
  const custom = oled?.details?.custom || oled?.details?.metrics?.custom || {};
  const state = oled?.details?.state || {};
  return {
    fill: Number(custom.vramFillPercentage ?? NaN),
    displayOn: custom.displayOn ?? custom.powerStatus ?? null,
    i2cRxBytes: state.i2cRxBytes ?? null,
    vramLitBytes: Array.from(state.vram || []).filter((b) => b).length,
    summary: String(oled?.summary || '').slice(0, 160),
  };
}

test.describe('ESP32sc user OLED — "Hello!" host-model truth', () => {
  test.setTimeout(240000);

  test.beforeEach(async ({ page }) => {
    page.on('console', (m) => {
      const t = m.text();
      if (/Esp32ScRunner|esp32sim/i.test(t)) console.log('SC_OLED_WORKER:', t.slice(0, 400));
    });
    page.on('pageerror', (e) => console.log('SC_OLED_PAGEERROR:', String(e.message || e).slice(0, 300)));
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(8000);
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
  });

  test('guest needle + non-dark OLED VRAM (I2C 0x3C, GPIO21/22)', async ({ page }) => {
    // Other lanes edit shared sources while this suite runs; a Vite HMR full
    // reload can destroy the evaluate context mid-run. Restart the WHOLE
    // circuit on a fresh page rather than reporting a false OLED failure.
    // Assertions are unchanged — only navigation errors are retried.
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 30000 });
        const setup = await page.evaluate((c) => window.OpenHWE2E.setupCircuit(c), CIRCUIT);
        expect(setup.ok).toBe(true);

        const verdict = await page.evaluate(() => window.OpenHWE2E.run({
          forMs: 15000, selectTelemetry: ['oled1'], serialNeedle: 'SC_OLED_HELLO', telemetryMode: 'detail',
        }));
        const snap = await page.evaluate(() => window.OpenHWE2E.snapshot() || {});
        console.log('SC_OLED_VERDICT:', JSON.stringify({
          ok: verdict.ok, pass: verdict.pass, reasons: verdict.reasons,
          serialLines: verdict.serialLines, serial: String(verdict.serial || '').slice(-1200),
        }));
        console.log('SC_OLED_HOST:', JSON.stringify(oledFrom(snap)));

        const shot = '/tmp/opencode/esp32sc-oled-' + (process.env.SC_OLED_PHASE || 'final') + '.png';
        await page.screenshot({ path: shot, fullPage: true });
        console.log('SC_OLED_SCREENSHOT:', shot);

        expect(verdict.ok).toBe(true);
        expect(verdict.pass).toBe(true);
        expect(verdict.serial || '').toContain('SC_OLED_SETUP');
        expect(verdict.serial || '').toContain('SC_OLED_HELLO');
        // HOST TRUTH: pixels lit, display on, model saw the guest bytes.
        // Require a legible glyph bitmap, not one stray lit pixel: the full
        // "Hello!" text lights ~3.4 % of VRAM / ~78 bytes on this sketch.
        expect(oledFrom(snap).fill).toBeGreaterThan(1);
        expect(oledFrom(snap).vramLitBytes).toBeGreaterThan(40);
        expect(oledFrom(snap).displayOn === true || oledFrom(snap).displayOn === 'On').toBe(true);
        expect(oledFrom(snap).i2cRxBytes).toBeGreaterThan(0);

        await page.evaluate(() => window.OpenHWE2E.stop());
        await page.waitForTimeout(800);
        return;
      } catch (e) {
        const msg = String(e?.message || e);
        if (!/Execution context was destroyed|navigation|Target closed/i.test(msg) || attempt === 2) throw e;
        console.log('SC_OLED_RETRY after HMR', attempt, msg.slice(0, 160));
        lastError = e;
        await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(3000);
      }
    }
    throw lastError;
  });
});
