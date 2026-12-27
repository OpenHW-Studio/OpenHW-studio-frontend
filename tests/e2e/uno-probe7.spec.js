import { test, expect } from '@playwright/test';

// T2 alternation probe: 6 fresh-page browser compiles of a T2-class
// sketch (Wire.h only). Each iteration is a cold page/context like the
// sweep cells. Logs compileSource + fallback code/reason per iteration.
test('probe T2 cold browser compiles x6', async ({ page }) => {
  test.setTimeout(600000);
  const logs = [];
  page.on('console', (m) => {
    const t = m.text();
    if (/in-browser unavailable|Compile Cache|compiler worker|recycled/i.test(t)) logs.push(t.slice(0, 300));
  });
  await page.addInitScript(() => {
    window.localStorage.setItem('openhw-tour-completed', 'true');
    window.localStorage.setItem('openhw.compiler.mode', 'browser');
  });
  const code = '#include <Wire.h>\nvoid setup(){Serial.begin(9600);Wire.begin();Serial.println("PROBE7_OK");}\nvoid loop(){delay(1000);}\n';
  for (let i = 0; i < 6; i++) {
    await page.goto('/simulator', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(() => !!window.OpenHWE2E?.setupCircuit, null, { timeout: 60000 });
    await page.waitForTimeout(3000);
    await page.evaluate((c) => window.OpenHWE2E.setupCircuit({
      components: [{ id: 'uno1', type: 'openhw-arduino-uno', attrs: {}, x: 100, y: 100 }],
      wires: [], code: c,
    }), code);
    const verdict = await page.evaluate(() => window.OpenHWE2E.run({ forMs: 6000, serialNeedle: 'PROBE7_OK', telemetryMode: 'detail' }));
    const result = await page.evaluate(() => window.__openhwLastCompileResult || null);
    console.log(`PROBE7_RUN_${i} source=${result?.compileSource} fb=${result?.compilerFallback?.code || ''} reason=${String(result?.compilerFallback?.reason || '').slice(0, 120)} pass=${verdict.pass}`);
    await page.evaluate(() => window.OpenHWE2E.stop()).catch(() => {});
    await page.waitForTimeout(1200);
  }
  console.log('PROBE7_LOGS:', JSON.stringify(logs.slice(0, 25), null, 1).slice(0, 4000));
  expect(true).toBe(true);
});
