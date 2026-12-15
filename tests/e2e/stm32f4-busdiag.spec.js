import { test, expect } from '@playwright/test';

// Diagnostic (round-6 B): F411 SPI-stage sketch — run() hangs instead of
// returning after forMs. Poll snapshot() while run() is pending and
// capture navigations/console to separate runner-hang vs page-reload.
test.describe('F411 bus diag', () => {
  test.setTimeout(300000);
  test('spi stage diag', async ({ page }) => {
    const logs = [];
    page.on('console', (m) => logs.push(`console.${m.type()}: ${m.text().slice(0, 250)}`));
    page.on('pageerror', (e) => logs.push(`pageerror: ${String(e).slice(0, 250)}`));
    page.on('framenavigated', (f) => logs.push(`nav: ${f.url().slice(0, 160)}`));
    await page.route('**/api/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/compile')) return route.continue();
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.addInitScript(() => {
      window.localStorage.setItem('openhw-tour-completed', 'true');
      window.localStorage.setItem('openhw.compiler.mode', 'backend');
    });
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 90000 });
    await page.waitForTimeout(10000);
    const B411 = { id: 'f411', type: 'openhw-stm32f411', attrs: {}, x: 100, y: 100 };
    const code = `#include <SPI.h>
void setup(){Serial.begin(9600);Serial.println("S0");SPI.begin();Serial.println("S1");SPI.beginTransaction(SPISettings(1000000,MSBFIRST,SPI_MODE0));Serial.println("S2");pinMode(PA4,OUTPUT);digitalWrite(PA4,LOW);SPI.transfer(0x0C);SPI.transfer(0x01);digitalWrite(PA4,HIGH);Serial.println("S3");Serial.println("STAGE_DONE");}
void loop(){delay(1000);}
`;
    const setup = await page.evaluate((a) => window.OpenHWE2E.setupCircuit(a), {
      components: [B411, { id: 'mx1', type: 'openhw-max7219', attrs: {}, x: 450, y: 120 }],
      wires: [{ from: 'f411:PA7', to: 'mx1:DIN' }, { from: 'f411:PA5', to: 'mx1:CLK' }, { from: 'f411:PA4', to: 'mx1:CS' }, { from: 'f411:3V3', to: 'mx1:VCC' }, { from: 'f411:GND.1', to: 'mx1:GND' }],
      code,
    });
    console.log('DIAG setup=', JSON.stringify(setup).slice(0, 400));
    // Compile lands async after setupCircuit (cold backend cache): the
    // app reloads to apply the firmware when it arrives, destroying
    // contexts mid-run. Wait for the compile result before run().
    const compile = await page.waitForFunction(() => window.__openhwLastCompileResult || null, null, { timeout: 240000 })
      .then((h) => h.jsonValue()).catch((e) => ({ err: String(e).slice(0, 160) }));
    console.log('DIAG compile=', JSON.stringify(compile).slice(0, 500));
    await page.waitForTimeout(3000);
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 }).catch(() => {});
    console.log('DIAG pagelogs@compile=', logs.slice(-8).join(' | '));
    let verdict = null, verdictErr = null;
    const runP = page.evaluate(() => window.OpenHWE2E.run({ forMs: 60000, serialNeedle: 'STAGE_DONE', telemetryMode: 'detail' }))
      .then((v) => { verdict = v; }).catch((e) => { verdictErr = String(e).slice(0, 300); });
    for (let i = 0; i < 14; i++) {
      await page.waitForTimeout(5000);
      const snap = await page.evaluate(() => window.OpenHWE2E.snapshot?.() || null).catch((e) => ({ err: String(e).slice(0, 120) }));
      console.log(`DIAG poll${i} verdict=${verdict ? 'done' : (verdictErr ? 'err:' + verdictErr.slice(0, 80) : 'pending')} snapSerial=${JSON.stringify(String(snap?.serialText || snap?.err || '').slice(0, 160))} snapKeys=${snap ? Object.keys(snap).slice(0, 12).join(',') : '-'}`);
      if (verdict || verdictErr) break;
    }
    console.log('DIAG verdict=', JSON.stringify(verdict).slice(0, 700), 'err=', verdictErr);
    console.log('DIAG pagelogs=\n' + logs.slice(-30).join('\n'));
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1500);
    expect(setup.ok).toBe(true);
  });
});
