import { test, expect } from '@playwright/test';

// FE-C round 9 — FT5336 capacitive touch (DISCO-F429ZI panel controller).
// Guest Arduino sketch reads the FT5336 register map over I2C at 7-bit
// 0x38 (TD_STATUS 0x02, TOUCH1_XH/XL 0x03/0x04, TOUCH1_YH/YL 0x05/0x06 —
// FocalTech FT5336 public register map) and prints decoded coordinates.
// The runner taps I2C1, so Wire is remapped to I2C1 (PB7/PB6) before
// begin() — same move as stm32f4-429-periph (silicon FT5336 sits on
// I2C3; the tapped bus is the runner's contract, documented in the
// runner patch text).
// Touch injection rides the E2E event channel: {type:'touch',x,y} press
// at 9s, {type:'touch-release'} at 17s → component onEvent →
// setTouchPoint. Pre-runner-patch the reads are served by the JS tap
// bridge (FT6206-format image: TD_STATUS bit0, XH bit7 set); post-patch
// by the engine regfile mirror (FT5336 format). Both agree on TD==1,
// XH&0x0F, XL, YH&0x0F, YL — the asserts mask the format-specific bits.
const CODE = `
#include <Wire.h>
// Single-byte register reads (the stm32f4-components i2c2 batch shape:
// rd8 at 0x38 for TS_ID/TS_TD). A 5-byte burst read worked once then
// wedged the guest in Wire on iteration 2 (FT_SHORT:0 + hang, observed
// 2026-12-13) — tap-bridge repeated-start hazard, tracked separately.
uint8_t rd8(uint8_t a, uint8_t r){Wire.beginTransmission(a);Wire.write(r);Wire.endTransmission(false);Wire.requestFrom(a,(uint8_t)1);return Wire.available()?Wire.read():0xEE;}
void setup(){ Serial.begin(9600); Serial.println("FT5336_RDY");
  Wire.setSDA(PB7); Wire.setSCL(PB6); Wire.begin(); }
void loop(){
  static int seenTouch = 0, seenRelease = 0;
  int td = rd8(0x38, 0x02) & 0x0F;
  int xh = rd8(0x38, 0x03), xl = rd8(0x38, 0x04);
  int yh = rd8(0x38, 0x05), yl = rd8(0x38, 0x06);
  int x = ((xh & 0x0F) << 8) | xl;
  int y = ((yh & 0x0F) << 8) | yl;
  if (xl != 0xEE && yl != 0xEE) {
    Serial.print("FT TD:"); Serial.print(td);
    Serial.print(" XH:"); Serial.print(xh, HEX);
    Serial.print(" XL:"); Serial.print(xl, HEX);
    Serial.print(" YH:"); Serial.print(yh, HEX);
    Serial.print(" YL:"); Serial.print(yl, HEX);
    Serial.print(" X:"); Serial.print(x);
    Serial.print(" Y:"); Serial.println(y);
    if (td >= 1 && x == 300 && y == 400 && !seenTouch) { seenTouch = 1; Serial.println("FT_TOUCH_SEEN"); }
    if (seenTouch && td == 0 && !seenRelease) { seenRelease = 1; Serial.println("FT_RELEASE_SEEN"); }
  } else {
    Serial.println("FT_SHORT");
  }
  delay(500);
}
`;

test.describe('F429 FT5336 touch (regfile/tap register read + injection)', () => {
  test.setTimeout(300000);
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
    });
  });

  test('idle → touch (300,400) → release over I2C 0x38', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
    });
    page.on('pageerror', (e) => console.log('FT5336 PAGEERR:', String(e.message).slice(0, 300)));
    page.on('console', (m) => { const t = m.text(); if (/error|fail|compile|ili9341|stm32f4/i.test(t)) console.log('FT5336 CONSOLE:', t.slice(0, 300)); });
    page.on('worker', (w) => w.on('console', (m) => { const t = m.text(); if (/error|fail|compile|ili9341|stm32f4/i.test(t)) console.log('FT5336 WORKERCON:', t.slice(0, 300)); }));
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    // Cold vite start full-reloads once deps optimize (components-spec
    // RECOVER pattern): wait for the harness, and replay once if the
    // reload destroys the context mid-evaluate.
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(8000);
    const attempt = async () => {
    const setup = await page.evaluate((code) => window.OpenHWE2E.setupCircuit({
      components: [
        { id: 'f42', type: 'openhw-stm32f429', attrs: {}, x: 100, y: 100 },
        { id: 'tch', type: 'openhw-ili9341-touch', attrs: {}, x: 450, y: 120 },
      ],
      wires: [
        { from: 'f42:PB7', to: 'tch:SDA' },
        { from: 'f42:PB6', to: 'tch:SCL' },
        { from: 'f42:3V3', to: 'tch:VCC' },
        { from: 'f42:SWD_GND', to: 'tch:GND' },
      ],
      code,
    }), CODE);
    expect(setup.ok).toBe(true);
    return page.evaluate(() => window.OpenHWE2E.run({
      forMs: 60000, selectTelemetry: ['tch'], serialNeedle: 'FT_RELEASE_SEEN',
      telemetryMode: 'detail',
      events: [
        { compId: 'tch', event: { type: 'touch', x: 300, y: 400 }, afterMs: 9000 },
        { compId: 'tch', event: { type: 'touch-release' }, afterMs: 17000 },
      ],
    }));
    };
    let verdict;
    for (let tries = 0; ; tries++) {
      try {
        verdict = await attempt();
        break;
      } catch (err) {
        if (!/Execution context was destroyed|navigat/i.test(String(err?.message || '')) || tries >= 2) throw err;
        console.log(`FT5336 RECOVER${tries}:`, String(err.message).slice(0, 120));
        await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
        await page.waitForTimeout(8000);
      }
    }
    expect(verdict.ok).toBe(true);
    const compile = await page.evaluate(() => window.__openhwLastCompileResult || null).catch(() => null);
    console.log('FT5336 compile:', JSON.stringify(compile).slice(0, 800));
    console.log('FT5336 reasons:', JSON.stringify(verdict.reasons || []), 'lines:', verdict.serialLines);
    console.log('FT5336 serial:', JSON.stringify((verdict.serial || '').slice(0, 1200)));
    expect(verdict.pass).toBe(true);
    const serial = String(verdict.serial || '');
    expect(serial).toContain('FT5336_RDY');
    // Idle read before the press: TD_STATUS 0.
    expect(serial).toMatch(/FT TD:0 /);
    // Pressed coordinates decoded by the guest from regs 0x03..0x06.
    expect(serial).toMatch(/FT TD:1 .* X:300 Y:400/);
    expect(serial).toContain('FT_TOUCH_SEEN');
    expect(serial).toContain('FT_RELEASE_SEEN');
    expect(serial).not.toContain('FT_SHORT');
    await page.evaluate(() => window.OpenHWE2E.stop());
    await page.waitForTimeout(2000);
  });
});
