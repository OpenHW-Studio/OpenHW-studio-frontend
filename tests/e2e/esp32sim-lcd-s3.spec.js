import { test, expect } from '@playwright/test';

// ESP32-S3 LCD (i80 + RGB) and camera-control register browser cell
// (FEATURES.md LCD row, S3 column). Guest firmware is a raw-register
// stimulus (esp32-dac pattern) against the LCD_CAM block (base
// 0x60041000, block 0x41 — esp32s3/tests/lcd_i80.rs header; offsets
// IDF v5.5.4 soc/lcd_cam_reg.h via esp32s3/src/periph.rs LcdCam):
//   LCD_CMD_VAL (0x28) write/readback,
//   LCD_USER (0x14) i80 START|CMD|CMD_2_CYCLE readback (bits 27/26/31),
//   LCD_CTRL (0x1c) RGB geometry + RGB_MODE_EN (bit31) readback,
//   LCD_CTRL1 (0x20) timing readback,
//   CAM_CTRL (0x04) CAM_UPDATE self-clear + CAM_CTRL1 (0x08) CAM_START
//   readback.
// Honest scope: the i80 byte burst itself is delivered to the engine
// board's lcd_i80 hook, for which the wasm bridge exports no take-home
// ABI, so this cell proves the browser WASM register path (the same
// values the native proofs assert: esp32s3/tests/lcd_i80.rs 3/3 and
// the RGB register proof behind FEATURES.md Display and camera).
// Byte-exact burst delivery remains native-proven.
const CODE = [
  'static volatile uint32_t *const LCD = (volatile uint32_t*)0x60041000u;',
  'static uint32_t rd(uint32_t off){ return LCD[off>>2]; }',
  'static void wr(uint32_t off, uint32_t v){ LCD[off>>2]=v; }',
  'void setup(){',
  '  Serial.begin(115200);',
  '  Serial.println("LCD_READY");',
  '  wr(0x28, 0x2Cu);',
  '  Serial.print("LCD_CMDVAL="); Serial.println(rd(0x28), HEX);',
  '  wr(0x14, (1u<<27)|(1u<<26)|(1u<<31));',
  '  Serial.print("LCD_USER="); Serial.println(rd(0x14), HEX);',
  '  wr(0x1c, (1u<<31) | (319u<<11) | (239u<<21));',
  '  Serial.print("LCD_CTRL="); Serial.println(rd(0x1c), HEX);',
  '  wr(0x20, (479u<<8) | (171u<<20));',
  '  Serial.print("LCD_CTRL1="); Serial.println(rd(0x20), HEX);',
  '  wr(0x00, 0x00020001u);',
  '  Serial.print("LCD_CLK="); Serial.println(rd(0x00), HEX);',
  '  wr(0x04, (1u<<29)|(1u<<4));',
  '  Serial.print("CAM_CTRL="); Serial.println(rd(0x04), HEX);',
  '  wr(0x08, (1u<<29));',
  '  Serial.print("CAM_CTRL1="); Serial.println(rd(0x08), HEX);',
  '  Serial.println("LCD_DONE");',
  '}',
  'void loop(){ delay(1000); }',
].join('\n') + '\n';

test.describe('ESP32-S3 LCD_CAM registers (i80 cmd + RGB geometry + cam ctrl)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('guest MMIO readbacks match engine register model', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    page.on('pageerror', (e) => console.log('LCD_PAGEERROR:', String(e.message || e).slice(0, 300)));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E, null, { timeout: 60000 });
      await page.waitForTimeout(2000);
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'board1', type: 'openhw-esp32s3', attrs: {}, x: 100, y: 100 }],
      wires: [],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({
      forMs: 90000, selectTelemetry: [], serialNeedle: 'LCD_DONE', telemetryMode: 'detail',
    }));
    expect(verdict.ok).toBe(true);
    console.log('LCD-S3 verdict:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('LCD-S3 serial:', (verdict.serial || '').slice(0, 900));
    const serial = verdict.serial || '';
    expect(serial).toContain('LCD_CMDVAL=2C');
    // USER: START(27)|CMD(26)|CMD_2_CYCLE(31) = 0x8C000000; read masks
    // only bits 20/28 (periph.rs read 0x14), so the value persists.
    expect(serial).toContain('LCD_USER=8C000000');
    // CTRL: RGB_EN(31) | (319<<11) | (239<<21) = 0x9DE9F800
    expect(serial).toContain('LCD_CTRL=9DE9F800');
    // CTRL1: (479<<8) | (171<<20) = 0xAB1DF00
    expect(serial).toContain('LCD_CTRL1=AB1DF00');
    expect(serial).toContain('LCD_CLK=20001');
    // CAM_CTRL: write (1<<29)|(1<<4 CAM_UPDATE); UPDATE self-clears.
    expect(serial).toContain('CAM_CTRL=20000000');
    expect(serial).toContain('CAM_CTRL1=20000000');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
